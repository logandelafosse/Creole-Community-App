// Groups: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Groups, joining and search (K44). The server decides what a caller may see;
// this file calls the api functions and shapes their rows.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { term, type TermRef } from '@kv/localization';

export type Visibility = 'public' | 'private';
export type JoinPolicy = 'open' | 'approval';
export type Role = 'member' | 'organizer' | 'owner';

/** A group as anyone may see it: no member list, only a count. */
export type GroupCard = {
  id: string;
  name: string;
  description: string | null;
  photoMediaId: string | null;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  memberCount: number;
  /** The caller's role, or null when not a member. */
  myRole: Role | null;
};

/** Where the caller stands: not in it, asked to join, or a member with a role. */
export type Membership = 'none' | 'requested' | Role;

/** What the caller may do in a group, as the server decides it. */
export type GroupRights = {
  /** Read its posts. */
  read: boolean;
  post: boolean;
  join: boolean;
  leave: boolean;
  seeMembers: boolean;
};

/** A group's card with my membership and what I may do (the group page). */
export type GroupView = GroupCard & { membership: Membership; may: GroupRights };

/** One member as the member list shows them; a hidden profile has no name or photo. */
export type GroupMember = {
  id: string;
  kind: string;
  name: string | null;
  avatarMediaId: string | null;
  hidden: boolean;
  role: Role;
};

/** A place to carry on the member list from: the last member's join time and id. */
export type MemberCursor = { at: string; id: string };

export type MemberPage = { items: GroupMember[]; next: MemberCursor | null };

/** A place to carry on a search from: the last row's name and id. */
export type Cursor = { name: string; id: string };

export type GroupPage = { items: GroupCard[]; next: Cursor | null };

/** What joining did: a member at once, or a request waiting for an organizer. */
export type JoinResult = 'joined' | 'requested';

export const PAGE_SIZE = 30;

type Row = {
  group_id: string | null;
  name: string | null;
  description: string | null;
  photo_media_id: string | null;
  visibility: string | null;
  join_policy: string | null;
  member_count: number | null;
  my_role: string | null;
};

const isVisibility = (v: unknown): v is Visibility => v === 'public' || v === 'private';
const isJoinPolicy = (v: unknown): v is JoinPolicy => v === 'open' || v === 'approval';
const isRole = (v: unknown): v is Role => v === 'member' || v === 'organizer' || v === 'owner';

function card(r: Row): GroupCard | null {
  if (!r.group_id || !r.name || !isVisibility(r.visibility) || !isJoinPolicy(r.join_policy)) {
    return null;
  }
  return {
    id: r.group_id,
    name: r.name,
    description: r.description,
    photoMediaId: r.photo_media_id,
    visibility: r.visibility,
    joinPolicy: r.join_policy,
    memberCount: r.member_count ?? 0,
    myRole: isRole(r.my_role) ? r.my_role : null,
  };
}

/**
 * Groups whose name or description contains `search`, ignoring case and
 * accents, by name. Private groups are listed too: their card only.
 */
export async function searchGroups(
  client: Client,
  search: string,
  after?: Cursor | null,
  size = PAGE_SIZE,
): Promise<Result<GroupPage>> {
  const res = await client.rpc('search_groups', {
    search,
    page_size: size,
    ...(after ? { cursor_name: after.name, cursor_id: after.id } : {}),
  });
  if (!res.ok) return res;
  const items = res.value.flatMap((r) => card(r) ?? []);
  const last = items[items.length - 1];
  return ok({
    items,
    next: items.length === size && last ? { name: last.name, id: last.id } : null,
  });
}

/**
 * One group's card, my membership and what I may do there. `not_found` when
 * it's gone.
 */
export async function getGroup(client: Client, groupId: string): Promise<Result<GroupView>> {
  const res = await client.rpc('group_view', { group: groupId });
  if (!res.ok) return res;
  const row = res.value[0];
  const found = row ? card(row) : null;
  if (!row || !found) return err('not_found');
  return ok({
    ...found,
    membership: found.myRole ?? (row.requested ? 'requested' : 'none'),
    may: {
      read: row.may_read ?? false,
      post: row.may_post ?? false,
      join: row.may_join ?? false,
      leave: row.may_leave ?? false,
      seeMembers: row.may_see_members ?? false,
    },
  });
}

/**
 * A group's members, by when they joined. For its members only: anyone else
 * gets `forbidden`.
 */
export async function listGroupMembers(
  client: Client,
  groupId: string,
  after?: MemberCursor | null,
  size = PAGE_SIZE,
): Promise<Result<MemberPage>> {
  const res = await client.rpc('group_members', {
    group: groupId,
    page_size: size,
    ...(after ? { cursor_at: after.at, cursor_id: after.id } : {}),
  });
  if (!res.ok) return res;
  const items: GroupMember[] = [];
  let last: MemberCursor | null = null;
  for (const r of res.value) {
    if (!r.actor_id || !r.kind || !r.joined_at || !isRole(r.role)) continue;
    items.push({
      id: r.actor_id,
      kind: r.kind,
      name: r.name ?? null,
      avatarMediaId: r.avatar_media_id ?? null,
      hidden: r.hidden ?? false,
      role: r.role,
    });
    last = { at: r.joined_at, id: r.actor_id };
  }
  return ok({ items, next: res.value.length === size ? last : null });
}

/** The groups an actor is in that I may know about: public ones and ones we share. */
export async function listActorGroups(
  client: Client,
  actorId: string,
): Promise<Result<GroupCard[]>> {
  const res = await client.rpc('actor_groups', { actor: actorId });
  if (!res.ok) return res;
  return ok(res.value.flatMap((r) => card(r) ?? []));
}

/** Join an open group at once, or ask to join an approval group. */
export async function join(client: Client, groupId: string): Promise<Result<JoinResult>> {
  const res = await client.rpc('join', { group: groupId });
  if (!res.ok) return res;
  return res.value === 'joined' || res.value === 'requested' ? ok(res.value) : err('unknown');
}

/**
 * Leave a group, or withdraw a request to join. An owner gets
 * `owner_must_hand_over` until someone else owns the group.
 */
export async function leave(client: Client, groupId: string): Promise<Result<null>> {
  const res = await client.rpc('leave', { group: groupId });
  return res.ok ? ok(null) : res;
}

/** A group the caller may post in, for the composer's choices. */
export type PostableGroup = Pick<
  GroupCard,
  'id' | 'name' | 'photoMediaId' | 'visibility' | 'myRole'
>;

/** The active groups I belong to and may post in, by name. */
export async function listPostableGroups(client: Client): Promise<Result<PostableGroup[]>> {
  const res = await client.rpc('postable_groups', {});
  if (!res.ok) return res;
  return ok(
    res.value.flatMap((r): PostableGroup[] =>
      r.group_id && r.name && isVisibility(r.visibility)
        ? [
            {
              id: r.group_id,
              name: r.name,
              photoMediaId: r.photo_media_id ?? null,
              visibility: r.visibility,
              myRole: isRole(r.my_role) ? r.my_role : null,
            },
          ]
        : [],
    ),
  );
}

// Starting a group (K56) -----------------------------------------------------------

/** Must match the checks on groups.groups: name and description length in characters. */
export const GROUP_LIMITS = { name: 80, description: 1000 } as const;

/** Why I may not start a group: the server's reason, my active days and the days needed. */
export type CreateRefusal = { reason: string; activeDays: number; requiredDays: number };

/**
 * Whether I may start a group: null when I may, otherwise why not. An admin,
 * an owner of a group, or a member with enough active days and no current
 * sanction may.
 */
export async function canCreateGroup(client: Client): Promise<Result<CreateRefusal | null>> {
  const res = await client.rpc('can_create_group', {});
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row) return err('unknown');
  if (row.allowed) return ok(null);
  return ok({
    reason: row.reason ?? 'unknown',
    activeDays: row.active_days ?? 0,
    requiredDays: row.required_days ?? 0,
  });
}

/** The refusal in plain words, for the create screen. */
export function createRefusal(refusal: CreateRefusal): TermRef {
  if (refusal.reason === 'too_few_active_days') {
    return term('groups.create.tooFewDays', {
      days: refusal.activeDays,
      needed: refusal.requiredDays,
    });
  }
  return term(
    refusal.reason === 'sanctioned' ? 'groups.create.sanctioned' : 'groups.create.notNow',
  );
}

export type GroupFields = { name: string; description: string };

export type GroupErrors = { name?: 'empty' | 'too_long'; description?: 'too_long' };

// Characters as the server counts them (code points), after trimming.
const chars = (s: string) => Array.from(s.trim()).length;

/** Field errors for a group about to be made; an empty object when it may go. */
export function validateGroup(fields: GroupFields): GroupErrors {
  const errors: GroupErrors = {};
  const name = chars(fields.name);
  if (name === 0) errors.name = 'empty';
  else if (name > GROUP_LIMITS.name) errors.name = 'too_long';
  if (chars(fields.description) > GROUP_LIMITS.description) errors.description = 'too_long';
  return errors;
}

export type NewGroup = {
  name: string;
  description?: string | null;
  /** A group photo I uploaded (media purpose 'group'). */
  photoId?: string | null;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
};

/**
 * Start a group; I become its owner. Returns the new group's id; a repeat with the same
 * `key`, the first one's.
 */
export async function createGroup(
  client: Client,
  group: NewGroup,
  key?: string,
): Promise<Result<string>> {
  const description = group.description?.trim();
  const res = await client.rpc('create_group', {
    name: group.name.trim(),
    ...(description ? { description } : {}),
    ...(group.photoId ? { photo: group.photoId } : {}),
    visibility: group.visibility,
    join_policy: group.joinPolicy,
    ...(key ? { key } : {}),
  });
  if (!res.ok) return res;
  return typeof res.value === 'string' ? ok(res.value) : err('unknown');
}

// Managing members (K58) -------------------------------------------------------------
// For a group's organizers; the server refuses anyone else with `forbidden`.

/** Someone waiting to join; a hidden profile has no name or photo. */
export type JoinRequest = {
  id: string;
  actorId: string;
  kind: string;
  name: string | null;
  avatarMediaId: string | null;
  hidden: boolean;
  askedAt: string;
};

/** A group's pending join requests, oldest first. */
export async function listJoinRequests(
  client: Client,
  groupId: string,
): Promise<Result<JoinRequest[]>> {
  const res = await client.rpc('list_join_requests', { group: groupId });
  if (!res.ok) return res;
  return ok(
    res.value.flatMap((r): JoinRequest[] =>
      r.request_id && r.actor_id && r.kind && r.created_at
        ? [
            {
              id: r.request_id,
              actorId: r.actor_id,
              kind: r.kind,
              name: r.name ?? null,
              avatarMediaId: r.avatar_media_id ?? null,
              hidden: r.hidden ?? false,
              askedAt: r.created_at,
            },
          ]
        : [],
    ),
  );
}

/** Let someone in (approve) or not. `already_decided` when another organizer answered first. */
export async function decideJoinRequest(
  client: Client,
  requestId: string,
  approve: boolean,
): Promise<Result<null>> {
  const res = await client.rpc('decide_join_request', { request: requestId, approve });
  return res.ok ? ok(null) : res;
}

/**
 * Remove a member. Only the owner removes an organizer; nobody removes the
 * owner (`owner_role_fixed`).
 */
export async function removeMember(
  client: Client,
  groupId: string,
  actorId: string,
): Promise<Result<null>> {
  const res = await client.rpc('remove_member', { group: groupId, actor: actorId });
  return res.ok ? ok(null) : res;
}

/** Make a member an organizer (`on`), or an organizer a member again. Owner only. */
export async function setOrganizer(
  client: Client,
  groupId: string,
  actorId: string,
  on: boolean,
): Promise<Result<null>> {
  const res = await client.rpc('set_organizer', { group: groupId, actor: actorId, on });
  return res.ok ? ok(null) : res;
}

/**
 * Give a group a photo I uploaded (media purpose 'group'), or remove its photo (null).
 * For its owner and organizers. Sending it again changes nothing more.
 */
export async function setGroupPhoto(
  client: Client,
  groupId: string,
  photoId: string | null,
): Promise<Result<null>> {
  const res = await client.rpc('set_group_photo', {
    group: groupId,
    ...(photoId ? { photo: photoId } : {}),
  });
  return res.ok ? ok(null) : res;
}
