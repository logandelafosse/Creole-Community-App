// Invite codes, the sign-up mode and approval (K30). The server checks codes
// and admin rights; this file only calls it and shapes the answers.
import { err, ok, type Client, type Result } from '@kv/kernel';

import { isAccessState, type AccessState } from './gate';

export const SIGNUP_MODES = ['invite_only', 'approval', 'open'] as const;
export type SignupMode = (typeof SIGNUP_MODES)[number];

/**
 * Redeems an invite code for the signed-in account. Refusals come back as
 * `invite_invalid`, `invite_used_up`, `invite_expired` or `rate_limited`.
 */
export async function redeemInvite(client: Client, code: string): Promise<Result<AccessState>> {
  if (!code.trim()) return err('invite_invalid');
  const res = await client.rpc('redeem_invite', { code: code.trim() });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row) return err('unknown');
  if (row.error) return err(row.error);
  return isAccessState(row.state) ? ok(row.state) : err('unknown');
}

// Admin calls. The screens for them come with admin access (Arc 8).

export async function setSignupMode(client: Client, mode: SignupMode): Promise<Result<null>> {
  const res = await client.rpc('set_signup_mode', { mode });
  return res.ok ? ok(null) : res;
}

/** Makes new codes. They are shown once: the database keeps only their hashes. */
export async function createInviteCodes(
  client: Client,
  count: number,
  options: { maxUses?: number; expiresAt?: Date } = {},
): Promise<Result<string[]>> {
  return client.rpc('create_invite_codes', {
    count,
    ...(options.maxUses !== undefined ? { max_uses: options.maxUses } : {}),
    ...(options.expiresAt ? { expires_at: options.expiresAt.toISOString() } : {}),
  });
}

/** Approves an account waiting for approval, or turns it down (purged by the daily cleanup). */
export async function approveAccount(
  client: Client,
  account: string,
  approve: boolean,
): Promise<Result<AccessState>> {
  const res = await client.rpc('approve_account', { account, approve });
  if (!res.ok) return res;
  return isAccessState(res.value) ? ok(res.value) : err('unknown');
}
