// Moderation: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Reports (K41). The server decides what happens to a report; members never
// see who reported what.
import { err, ok, type Client, type Json, type Result } from '@kv/kernel';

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

// ── Actions and the queue (K87) ────────────────────────────────────────────────
// The server checks authority for the scope on every call; these only shape
// the calls and the replies.

/**
 * Organizers hide, restore and dismiss in their own group; only global
 * moderators warn, suspend, and reopen a closed case (K89).
 */
export type ModerationAction = 'hide' | 'restore' | 'warn' | 'suspend' | 'dismiss' | 'reopen';

/** What an organizer may do in their group's queue. */
export const GROUP_ACTIONS: readonly ModerationAction[] = ['hide', 'restore', 'dismiss'];

/**
 * Where a queue lives: the global one (moderators; it holds every group's
 * cases too) or one group's (its organizers).
 */
export type Scope = { kind: 'global' } | { kind: 'group'; id: string };

/** What an action is about: a case, or a subject with or without an open case. */
export type ActTarget = { caseId: string } | { subjectType: SubjectType; subjectId: string };

export type CaseState = 'open' | 'resolved' | 'dismissed';

/** Must match the check in 0052. */
export const MAX_ACTION_NOTE = 1000;

export type QueueItem = {
  caseId: string;
  subjectType: SubjectType;
  subjectId: string;
  openedAt: string;
  waitSeconds: number;
  reportCount: number;
  reasons: ReportReason[];
};

export type Queue = { items: QueueItem[]; next: string | null };

export type CaseReport = {
  reason: ReportReason;
  note: string | null;
  createdAt: string;
  /** Sent only to global moderators, never to the member the case is about. */
  reporterActorId?: string;
};

export type CaseAction = {
  actionId: number;
  action: string;
  note: string | null;
  caseId: string | null;
  scopeKind: string;
  createdAt: string;
  byActorId: string | null;
};

export type CaseDetail = {
  caseId: string;
  subjectType: SubjectType;
  subjectId: string;
  scope: Scope;
  state: CaseState;
  /** Open, about something held and not hidden: only publishing or hiding it closes the case. */
  waiting: boolean;
  openedAt: string;
  closedAt: string | null;
  /** The subject as it stood at the first report; it outlives a delete. */
  evidence: { snapshot: Json; takenAt: string }[];
  reports: CaseReport[];
  /** Every action on the subject, oldest first. */
  actions: CaseAction[];
};

/** Open cases in one scope, oldest first. Errors: `forbidden`, `invalid`, the gate codes. */
export async function listQueue(
  client: Client,
  scope: Scope,
  cursor?: string | null,
): Promise<Result<Queue>> {
  const res = await client.rpc('list_queue', {
    scope_kind: scope.kind,
    ...(scope.kind === 'group' ? { scope_id: scope.id } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const items = res.value.map((r) => ({
    caseId: r.case_id,
    subjectType: r.subject_type as SubjectType,
    subjectId: r.subject_id,
    openedAt: r.opened_at,
    waitSeconds: r.wait_seconds ?? 0,
    reportCount: r.report_count ?? 0,
    reasons: (r.reasons ?? []) as ReportReason[],
  }));
  return ok({ items, next: res.value[res.value.length - 1]?.next_cursor ?? null });
}

type Obj = { [key: string]: Json | undefined };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** One case with its evidence, reports and past actions. Errors: `forbidden`, `not_found`. */
export async function getCase(client: Client, caseId: string): Promise<Result<CaseDetail>> {
  const res = await client.rpc('get_case', { case: caseId });
  if (!res.ok) return res;
  const c = res.value;
  if (!isObj(c) || !str(c.case_id)) return err('unknown');
  const scopeId = str(c.scope_id);
  return ok({
    caseId: str(c.case_id) ?? '',
    subjectType: str(c.subject_type) as SubjectType,
    subjectId: str(c.subject_id) ?? '',
    scope:
      c.scope_kind === 'group' && scopeId ? { kind: 'group', id: scopeId } : { kind: 'global' },
    state: str(c.state) as CaseState,
    waiting: c.waiting === true,
    openedAt: str(c.opened_at) ?? '',
    closedAt: str(c.closed_at),
    evidence: list(c.evidence).map((e) => ({
      snapshot: e.snapshot ?? null,
      takenAt: str(e.taken_at) ?? '',
    })),
    reports: list(c.reports).map((r) => {
      const reporter = str(r.reporter_actor_id);
      return {
        reason: str(r.reason) as ReportReason,
        note: str(r.note),
        createdAt: str(r.created_at) ?? '',
        ...(reporter ? { reporterActorId: reporter } : {}),
      };
    }),
    actions: list(c.actions).map((a) => ({
      actionId: typeof a.action_id === 'number' ? a.action_id : 0,
      action: str(a.action) ?? '',
      note: str(a.note),
      caseId: str(a.case_id),
      scopeKind: str(a.scope_kind) ?? '',
      createdAt: str(a.created_at) ?? '',
      byActorId: str(a.by_actor_id),
    })),
  });
}

/**
 * Act on a case or a subject; returns the action's id in the log. A note is
 * required; a suspension needs `until`, an ISO time in the future; a reopen
 * takes a closed case.
 * Errors: `invalid`, `forbidden`, `not_found`, `already_decided`, the gate codes.
 */
export async function act(
  client: Client,
  target: ActTarget,
  action: ModerationAction,
  note: string,
  /** `seen`: when the newest evidence shown was taken; a held text newer than it is refused with `conflict`. */
  opts: { until?: string; seen?: string } = {},
): Promise<Result<number>> {
  const why = note.trim();
  if (!why) return err('invalid', { fields: { note: 'required' } });
  if (Array.from(why).length > MAX_ACTION_NOTE) {
    return err('invalid', { fields: { note: 'too_long' } });
  }
  if (action === 'suspend' && !opts.until) return err('invalid', { fields: { until: 'required' } });
  // A reopen names a closed case, never a subject.
  if (action === 'reopen' && !('caseId' in target)) return err('invalid');
  const res = await client.rpc('act', {
    case_or_subject: {
      ...('caseId' in target
        ? { case_id: target.caseId }
        : { subject_type: target.subjectType, subject_id: target.subjectId }),
      ...(action === 'restore' && opts.seen ? { seen: opts.seen } : {}),
    },
    action,
    note: why,
    ...(action === 'suspend' && opts.until ? { until: opts.until } : {}),
  });
  return res.ok ? ok(res.value) : res;
}

// ── The action log (K91) ─────────────────────────────────────────────────────────
// Admins only on the server. Role changes are logged as grant_<role> and
// revoke_<role> on the member's profile; claims as approve_claim and reject_claim.

/** Narrows the log; leave a field out for all. */
export type ActionLogFilter = {
  scope?: 'global' | 'group';
  /** The moderator or admin who acted. */
  byAccount?: string;
  /** The account the action was about. */
  subjectAccount?: string;
};

export type LoggedAction = {
  actionId: number;
  action: string;
  scope: Scope;
  subjectType: string;
  subjectId: string;
  subjectAccountId: string | null;
  subjectName: string | null;
  byAccountId: string | null;
  byName: string | null;
  caseId: string | null;
  note: string | null;
  createdAt: string;
  /** How an admin can take the action back while it holds; null when they can't. */
  undo: ActionUndo | null;
  /** When the suspension would end by itself, while it can be ended. */
  suspendedUntil: string | null;
};

/** `end_suspension` lets the member back in; `remove_manager` leaves the page without one. */
export type ActionUndo = 'end_suspension' | 'remove_manager';

const undoOf = (v: string | null): ActionUndo | null =>
  v === 'end_suspension' || v === 'remove_manager' ? v : null;

export type ActionLogPage = { items: LoggedAction[]; next: string | null };

/** One page of the log, newest first. Errors: `forbidden`, `invalid`, the gate codes. */
export async function listActions(
  client: Client,
  filter: ActionLogFilter = {},
  cursor?: string | null,
): Promise<Result<ActionLogPage>> {
  const res = await client.rpc('list_actions', {
    filter: {
      ...(filter.scope ? { scope_kind: filter.scope } : {}),
      ...(filter.byAccount ? { by_account: filter.byAccount } : {}),
      ...(filter.subjectAccount ? { subject_account: filter.subjectAccount } : {}),
    },
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const items = res.value.map((r) => ({
    actionId: r.action_id,
    action: r.action,
    scope: (r.scope_kind === 'group' && r.scope_id
      ? { kind: 'group', id: r.scope_id }
      : { kind: 'global' }) as Scope,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    subjectAccountId: r.subject_account_id ?? null,
    subjectName: r.subject_name ?? null,
    byAccountId: r.by_account_id ?? null,
    byName: r.by_name ?? null,
    caseId: r.case_id ?? null,
    note: r.note ?? null,
    createdAt: r.created_at,
    undo: undoOf(r.undo),
    suspendedUntil: r.suspended_until ?? null,
  }));
  return ok({ items, next: res.value[res.value.length - 1]?.next_cursor ?? null });
}

/**
 * Takes a logged action back, with a note for the record. False when it no longer holds:
 * it ended by itself, or another admin took it back first. Admins only.
 * Errors: `invalid`, `forbidden`, `not_found`, the gate codes.
 */
export async function undoAction(
  client: Client,
  actionId: number,
  note: string,
): Promise<Result<boolean>> {
  return client.rpc('undo_action', { action_id: actionId, note: note.trim() });
}

/** A case waiting longer than this is marked in the queue (a marker only, K88). */
export const OVERDUE_AFTER_SECONDS = 24 * 3600;

/** The suspension lengths a moderator picks from, in days, shortest first. */
export const SUSPEND_DAYS = [1, 3, 7, 30] as const;

// ── The word filter (K92) ────────────────────────────────────────────────────────
// Admins only on the server. A change applies to the next write; the server
// stores terms normalized (lowercase, no accents) and logs each change.

export type FilterList = 'block' | 'hold';

export const FILTER_LISTS: readonly FilterList[] = ['block', 'hold'];

/** The longest term the server takes, after normalizing. */
export const MAX_FILTER_TERM = 60;

export type FilterTerm = { term: string; list: FilterList; version: number; createdAt: string };

/** The terms, by list then term. Errors: `forbidden`, the gate codes. */
export async function listWordFilter(client: Client): Promise<Result<FilterTerm[]>> {
  const res = await client.rpc('list_word_filter', {});
  if (!res.ok) return res;
  return ok(
    res.value.map((r) => ({
      term: r.term,
      list: (r.list === 'hold' ? 'hold' : 'block') as FilterList,
      version: r.version,
      createdAt: r.created_at,
    })),
  );
}

/** Terms to put on each list (a term on the other list moves) and terms to take off. */
export type WordFilterPatch = { block?: string[]; hold?: string[]; remove?: string[] };

/**
 * Changes the word filter; returns how many terms changed (0 when none did).
 * Errors: `invalid` (no term, a term twice, or one too long), `forbidden`, the gate codes.
 */
export async function updateWordFilter(
  client: Client,
  patch: WordFilterPatch,
): Promise<Result<number>> {
  const body: Record<string, string[]> = {};
  for (const key of ['block', 'hold', 'remove'] as const) {
    const terms = (patch[key] ?? []).map((t) => t.trim()).filter((t) => t !== '');
    if (terms.length > 0) body[key] = terms;
  }
  if (Object.keys(body).length === 0) return err('invalid');
  return client.rpc('update_word_filter', { patch: body as Json });
}
