// Page claims (K81): a member asks to manage a page, with proof; a moderator
// approves or rejects. The server checks everything again; this file gives
// the form its errors before anything is sent.
import { err, ok, type Client, type Result } from '@kv/kernel';

/** Must match the checks in 0049 and `actors.claim_max_photos`. */
export const CLAIM_LIMITS = { proof: 2000, note: 1000, photos: 4 };

export type ClaimState = 'pending' | 'approved' | 'rejected';

/** My newest claim on a page. `note` is the moderator's, if they left one. */
export type MyClaim = { id: string; state: ClaimState; note: string | null };

/** A pending claim as moderators see it. */
export type PendingClaim = {
  id: string;
  pageId: string;
  pageName: string;
  claimantId: string | null;
  claimantName: string | null;
  proof: string;
  photoIds: string[];
  createdAt: string;
};

export type Claims = { items: PendingClaim[]; next: string | null };

export type ClaimErrors = Partial<{ proof: 'required' | 'too_long'; photos: 'too_many' }>;

const length = (s: string) => Array.from(s.trim()).length;
const STATES: readonly string[] = ['pending', 'approved', 'rejected'];

export function validateClaim(proof: string, photos: number): ClaimErrors {
  const errors: ClaimErrors = {};
  if (length(proof) === 0) errors.proof = 'required';
  else if (length(proof) > CLAIM_LIMITS.proof) errors.proof = 'too_long';
  if (photos > CLAIM_LIMITS.photos) errors.photos = 'too_many';
  return errors;
}

/** My newest claim on the page, or null when I have none. */
export async function getMyClaim(client: Client, pageId: string): Promise<Result<MyClaim | null>> {
  const res = await client.view('my_claims', (q) =>
    q.eq('page_id', pageId).order('created_at', { ascending: false }).limit(1),
  );
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.claim_id || !STATES.includes(row.state)) return ok(null);
  return ok({ id: row.claim_id, state: row.state as ClaimState, note: row.note });
}

/**
 * Claims a page with a proof text and uploaded claim photos. Checks the draft
 * first (`invalid` with the field errors); returns the new claim's id.
 */
export async function submitClaim(
  client: Client,
  pageId: string,
  proof: string,
  photoIds: string[],
): Promise<Result<string>> {
  const errors = validateClaim(proof, photoIds.length);
  if (Object.keys(errors).length > 0) return err('invalid', { fields: errors });
  return client.rpc('submit_claim', {
    page: pageId,
    proof_text: proof.trim(),
    media_ids: photoIds,
  });
}

/** Pending claims, oldest first; pass `next` to read on. Moderators only. */
export async function listClaims(client: Client, cursor?: string | null): Promise<Result<Claims>> {
  const res = await client.rpc('list_claims', cursor ? { cursor } : {});
  if (!res.ok) return res;
  const items = res.value.flatMap((r) =>
    r.claim_id && r.page_id
      ? [
          {
            id: r.claim_id,
            pageId: r.page_id,
            pageName: r.page_name ?? '',
            claimantId: r.claimant_actor_id ?? null,
            claimantName: r.claimant_name ?? null,
            proof: r.proof_text ?? '',
            photoIds: r.proof_media_ids ?? [],
            createdAt: r.created_at,
          },
        ]
      : [],
  );
  return ok({ items, next: res.value[res.value.length - 1]?.next_cursor ?? null });
}

/** Approve or reject a claim, with an optional note to the claimant. Moderators only. */
export async function decideClaim(
  client: Client,
  claimId: string,
  approve: boolean,
  note = '',
): Promise<Result<null>> {
  if (length(note) > CLAIM_LIMITS.note) return err('invalid', { fields: { note: 'too_long' } });
  const res = await client.rpc('decide_claim', {
    claim: claimId,
    approve,
    ...(note.trim() ? { note: note.trim() } : {}),
  });
  return res.ok ? ok(null) : res;
}
