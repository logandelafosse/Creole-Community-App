// Groups: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Groups, joining and search (K44). The server decides what a caller may see;
// this file calls the api functions and shapes their rows.
import { err, ok, type Client, type Result } from '@kv/kernel';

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

/** A group's card plus whether the caller has asked to join and may post. */
export type Group = GroupCard & { requested: boolean; mayPost: boolean };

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
 * One group's card, my role, whether I asked to join and whether I may post.
 * `not_found` when it's gone.
 */
export async function getGroup(client: Client, groupId: string): Promise<Result<Group>> {
  const res = await client.rpc('get_group', { group: groupId });
  if (!res.ok) return res;
  const row = res.value[0];
  const found = row ? card(row) : null;
  return found
    ? ok({ ...found, requested: row?.requested ?? false, mayPost: row?.may_post ?? false })
    : err('not_found');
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
