// The admin screen's reads (K90). The server refuses them to anyone but an
// admin; getMyRoles only lets the app hide admin routes from everyone else.
import { err, ok, type Client, type Result } from '@kv/kernel';

import { SIGNUP_MODES, type SignupMode } from './invite';

export const COMMUNITY_ROLES = ['admin', 'moderator'] as const;
export type CommunityRole = (typeof COMMUNITY_ROLES)[number];

function isRole(value: unknown): value is CommunityRole {
  return typeof value === 'string' && (COMMUNITY_ROLES as readonly string[]).includes(value);
}

export function isSignupMode(value: unknown): value is SignupMode {
  return typeof value === 'string' && (SIGNUP_MODES as readonly string[]).includes(value);
}

/** The signed-in account's community roles. */
export async function getMyRoles(client: Client): Promise<Result<CommunityRole[]>> {
  const res = await client.rpc('get_my_roles', {});
  return res.ok ? ok(res.value.filter(isRole)) : res;
}

export async function getSignupMode(client: Client): Promise<Result<SignupMode>> {
  const res = await client.rpc('get_signup_mode', {});
  if (!res.ok) return res;
  return isSignupMode(res.value) ? ok(res.value) : err('unknown');
}

/** A code as the list shows it. The code itself is never stored, only its limits. */
export type InviteCode = {
  id: number;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  /** True when the expiry had passed when the list was read. */
  expired: boolean;
  /** When an admin cancelled it, or null. */
  cancelledAt: string | null;
  createdAt: string;
};

/** The server's page size for the code list. */
export const INVITE_PAGE_SIZE = 50;

/** Codes newest first; `next` is the `before` to pass for the following page. */
export async function listInviteCodes(
  client: Client,
  before?: number,
  now: Date = new Date(),
): Promise<Result<{ items: InviteCode[]; next: number | null }>> {
  const res = await client.rpc('list_invite_codes', before ? { before_id: before } : {});
  if (!res.ok) return res;
  const items = res.value.map((r) => ({
    id: r.code_id,
    maxUses: r.max_uses,
    uses: r.uses,
    expiresAt: r.expires_at ?? null,
    expired: r.expires_at ? new Date(r.expires_at).getTime() <= now.getTime() : false,
    cancelledAt: r.cancelled_at ?? null,
    createdAt: r.created_at,
  }));
  const last = items[items.length - 1];
  return ok({ items, next: items.length >= INVITE_PAGE_SIZE && last ? last.id : null });
}

/**
 * Cancels a code, so nobody else can join with it. False when there was
 * nothing to cancel: it is already cancelled, expired or used up.
 */
export async function cancelInviteCode(client: Client, codeId: number): Promise<Result<boolean>> {
  return client.rpc('cancel_invite_code', { code_id: codeId });
}

/** The most uses the server lists for one code. */
export const INVITE_USES_LIMIT = 200;

/** Someone who joined with a code. */
export type InviteUse = {
  accountId: string;
  /** Null until they have a profile name, and while their account is being deleted. */
  name: string | null;
  /** `leaving`: they asked to delete the account. `joining`: they haven't finished signing up. */
  standing: 'member' | 'joining' | 'leaving';
  usedAt: string;
};

function standing(state: string): InviteUse['standing'] {
  if (state === 'deletion_pending') return 'leaving';
  return state.startsWith('pending_') ? 'joining' : 'member';
}

/** Who joined with a code, the first use first. An erased account is not listed. */
export async function listInviteUses(client: Client, codeId: number): Promise<Result<InviteUse[]>> {
  const res = await client.rpc('list_invite_uses', { code_id: codeId });
  if (!res.ok) return res;
  return ok(
    res.value.map((r) => ({
      accountId: r.account_id,
      name: r.name ?? null,
      standing: standing(r.access_state),
      usedAt: r.used_at,
    })),
  );
}

/** The expiry in days for a new batch, as the form shows it: empty when the setting is 0. */
export async function getInviteDefaultDays(client: Client): Promise<Result<string>> {
  const res = await client.rpc('get_invite_default_days', {});
  if (!res.ok) return res;
  return ok(res.value >= 1 ? String(Math.min(res.value, INVITE_LIMITS.days)) : '');
}

/** An account waiting for approval. It has no profile yet. */
export type PendingAccount = {
  id: string;
  email: string | null;
  name: string | null;
  waitingSince: string;
};

/** Accounts waiting for approval, the longest wait first. */
export async function listPendingAccounts(client: Client): Promise<Result<PendingAccount[]>> {
  const res = await client.rpc('list_pending_accounts', {});
  if (!res.ok) return res;
  return ok(
    res.value.map((r) => ({
      id: r.account_id,
      email: r.email ?? null,
      name: r.name ?? null,
      waitingSince: r.waiting_since,
    })),
  );
}

/** An admin or moderator, or a member a search found, with their community roles. */
export type StaffMember = {
  accountId: string;
  actorId: string | null;
  name: string | null;
  roles: CommunityRole[];
};

/**
 * Admins and moderators, by name. With `search`, up to 20 active members
 * whose name holds it, to name a new one. Admins only.
 */
export async function listStaff(client: Client, search?: string): Promise<Result<StaffMember[]>> {
  const q = search?.trim();
  const res = await client.rpc('list_staff', q ? { search: q } : {});
  if (!res.ok) return res;
  return ok(
    res.value.map((r) => ({
      accountId: r.account_id,
      actorId: r.actor_id ?? null,
      name: r.name ?? null,
      roles: (r.roles ?? []).filter(isRole),
    })),
  );
}

/**
 * Names (`granted`) or removes a community role; false when nothing changed.
 * Errors: `forbidden`, `last_admin` (the last admin keeps their role),
 * `invalid`, `not_found`, the gate codes.
 */
export async function setRole(
  client: Client,
  accountId: string,
  role: CommunityRole,
  granted: boolean,
): Promise<Result<boolean>> {
  const res = await client.rpc('set_role', { account: accountId, role, granted });
  return res.ok ? ok(res.value) : res;
}

/** The server's limits on a batch of codes (api.create_invite_codes), and ours on expiry. */
export const INVITE_LIMITS = { count: 500, uses: 10000, days: 365 } as const;

export type InviteField = 'count' | 'uses' | 'days';
export type InviteForm = Record<InviteField, string>;
export type InviteRequest = { count: number; maxUses: number; expiresAt?: Date };

function whole(text: string, max: number): number | null {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= max ? n : null;
}

/** Checks the form; an empty `days` means the codes never expire. */
export function parseInviteForm(
  form: InviteForm,
  now: Date = new Date(),
): { ok: true; value: InviteRequest } | { ok: false; fields: InviteField[] } {
  const count = whole(form.count, INVITE_LIMITS.count);
  const maxUses = whole(form.uses, INVITE_LIMITS.uses);
  const noExpiry = form.days.trim() === '';
  const days = noExpiry ? null : whole(form.days, INVITE_LIMITS.days);
  const fields: InviteField[] = [];
  if (count === null) fields.push('count');
  if (maxUses === null) fields.push('uses');
  if (!noExpiry && days === null) fields.push('days');
  if (count === null || maxUses === null || fields.length > 0) return { ok: false, fields };
  return {
    ok: true,
    value: days
      ? { count, maxUses, expiresAt: new Date(now.getTime() + days * 86_400_000) }
      : { count, maxUses },
  };
}
