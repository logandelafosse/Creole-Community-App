// Onboarding suggestions (K59): the pages and groups an admin picks for the
// sign-up suggestions step, in the admin's order, with where I stand with
// each; and whether I still have that step to do.
import type { GroupCard, Membership, Role } from '@kv/groups';
import { ok, type Client, type Result } from '@kv/kernel';

/** A page to follow, and whether I follow it already. */
export type SuggestedPage = {
  kind: 'page';
  id: string;
  name: string;
  description: string | null;
  following: boolean;
};

/** A group to join, as its card shows it, and where I stand in it. */
export type SuggestedGroup = { kind: 'group'; group: GroupCard; membership: Membership };

export type Suggestion = SuggestedPage | SuggestedGroup;

/** One target for the admin's list. */
export type SuggestionRef = { kind: 'page' | 'group'; id: string };

type Row = {
  kind: string | null;
  ref_id: string | null;
  name: string | null;
  description: string | null;
  photo_media_id: string | null;
  visibility: string | null;
  join_policy: string | null;
  member_count: number | null;
  following: boolean | null;
  my_role: string | null;
  requested: boolean | null;
};

const isRole = (v: unknown): v is Role => v === 'member' || v === 'organizer' || v === 'owner';

function suggestion(r: Row): Suggestion | null {
  if (!r.ref_id || !r.name) return null;
  if (r.kind === 'actor') {
    return {
      kind: 'page',
      id: r.ref_id,
      name: r.name,
      description: r.description,
      following: r.following ?? false,
    };
  }
  if (r.kind !== 'group') return null;
  if (r.visibility !== 'public' && r.visibility !== 'private') return null;
  if (r.join_policy !== 'open' && r.join_policy !== 'approval') return null;
  const myRole = isRole(r.my_role) ? r.my_role : null;
  return {
    kind: 'group',
    group: {
      id: r.ref_id,
      name: r.name,
      description: r.description,
      photoMediaId: r.photo_media_id,
      visibility: r.visibility,
      joinPolicy: r.join_policy,
      memberCount: r.member_count ?? 0,
      myRole,
    },
    membership: myRole ?? (r.requested ? 'requested' : 'none'),
  };
}

/**
 * The suggested pages and groups, in the admin's order. Hidden, inactive or
 * deleted targets, and pages blocked either way or muted, are left out by the
 * server. `not_active` or `rules_not_accepted` for an account still at the gate.
 */
export async function getSuggestions(client: Client): Promise<Result<Suggestion[]>> {
  const res = await client.rpc('get_suggestions', {});
  if (!res.ok) return res;
  return ok((res.value as Row[]).flatMap((r) => suggestion(r) ?? []));
}

/**
 * Replaces the list, in this order. Admins only (`forbidden` for anyone else).
 * `invalid` for a member actor, a repeat or too many; `not_found` for a page or
 * group that is gone. Returns how many were saved.
 */
export async function setSuggestions(
  client: Client,
  refs: SuggestionRef[],
): Promise<Result<number>> {
  return client.rpc('set_suggestions', {
    refs: refs.map((r) => ({ kind: r.kind === 'page' ? 'actor' : 'group', id: r.id })),
  });
}

/** True while I still have the sign-up suggestions step to do. */
export async function suggestionsDue(client: Client): Promise<Result<boolean>> {
  const res = await client.rpc('suggestions_due', {});
  return res.ok ? ok(res.value === true) : res;
}

/** Skip or Continue: the suggestions step is done, whatever I followed or joined. */
export async function finishSuggestions(client: Client): Promise<Result<null>> {
  const res = await client.rpc('finish_suggestions', {});
  return res.ok ? ok(null) : res;
}
