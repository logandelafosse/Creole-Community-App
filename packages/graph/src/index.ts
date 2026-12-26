// Graph: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Follows, blocks and mutes (K37). The server decides who is hidden from whom;
// this file calls the api functions and shapes their rows.
import { err, ok, type Client, type Result } from '@kv/kernel';

export type ActorKind = 'member' | 'page';

/** One person or page in a follower, following, blocked or muted list. */
export type ListedActor = {
  id: string;
  kind: ActorKind;
  name: string | null;
  avatarMediaId: string | null;
  /** When they followed, or when the caller blocked or muted them. */
  since: string;
};

/** A place to carry on a list from: the last row's time and id. */
export type Cursor = { at: string; id: string };

export type Page = { items: ListedActor[]; next: Cursor | null };

/** How the caller stands with someone. Whether they blocked the caller is never shown. */
export type Relationship = {
  following: boolean;
  followedBy: boolean;
  blocking: boolean;
  muting: boolean;
  /** False for a page News or the calendar is published from: Mute isn't offered. */
  canMute: boolean;
};

export const NO_RELATIONSHIP: Relationship = {
  following: false,
  followedBy: false,
  blocking: false,
  muting: false,
  canMute: true,
};

export const PAGE_SIZE = 30;

type Row = {
  actor_id: string | null;
  kind: string | null;
  name: string | null;
  avatar_media_id: string | null;
};

const isKind = (v: unknown): v is ActorKind => v === 'member' || v === 'page';

function listed(rows: (Row & { since: string | null })[]): ListedActor[] {
  return rows.flatMap((r) =>
    r.actor_id && isKind(r.kind) && r.since
      ? [
          {
            id: r.actor_id,
            kind: r.kind,
            name: r.name,
            avatarMediaId: r.avatar_media_id,
            since: r.since,
          },
        ]
      : [],
  );
}

function page(items: ListedActor[], size: number): Page {
  const last = items[items.length - 1];
  return { items, next: items.length === size && last ? { at: last.since, id: last.id } : null };
}

const done = (res: Result<unknown>): Result<null> => (res.ok ? ok(null) : res);

/** Follow at once; no approval. `not_found` when the actor is gone or hidden. */
export async function follow(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('follow', { actor: actorId }));
}

export async function unfollow(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('unfollow', { actor: actorId }));
}

/** Block, which also removes follows both ways. */
export async function block(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('block', { actor: actorId }));
}

export async function unblock(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('unblock', { actor: actorId }));
}

/**
 * Mute quietly: their posts stop showing to the caller, and they aren't told.
 * `invalid` for a page that can't be muted (`canMute` is false).
 */
export async function mute(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('mute', { actor: actorId }));
}

export async function unmute(client: Client, actorId: string): Promise<Result<null>> {
  return done(await client.rpc('unmute', { actor: actorId }));
}

function cursorArgs(after?: Cursor | null) {
  return after ? { cursor_at: after.at, cursor_id: after.id } : {};
}

/** Who follows `actorId`, newest first, without anyone hidden from the caller. */
export async function listFollowers(
  client: Client,
  actorId: string,
  after?: Cursor | null,
  size = PAGE_SIZE,
): Promise<Result<Page>> {
  const res = await client.rpc('followers', {
    actor: actorId,
    page_size: size,
    ...cursorArgs(after),
  });
  if (!res.ok) return res;
  return ok(page(listed(res.value.map((r) => ({ ...r, since: r.followed_at }))), size));
}

/** Whom `actorId` follows, newest first, without anyone hidden from the caller. */
export async function listFollowing(
  client: Client,
  actorId: string,
  after?: Cursor | null,
  size = PAGE_SIZE,
): Promise<Result<Page>> {
  const res = await client.rpc('following', {
    actor: actorId,
    page_size: size,
    ...cursorArgs(after),
  });
  if (!res.ok) return res;
  return ok(page(listed(res.value.map((r) => ({ ...r, since: r.followed_at }))), size));
}

/** The people and pages the caller blocks, newest first. */
export async function listBlocked(client: Client): Promise<Result<ListedActor[]>> {
  const res = await client.rpc('my_blocked', {});
  if (!res.ok) return res;
  return ok(listed(res.value.map((r) => ({ ...r, since: r.blocked_at }))));
}

/** The people and pages the caller mutes, newest first: the way back to unmute them. */
export async function listMuted(
  client: Client,
  after?: Cursor | null,
  size = PAGE_SIZE,
): Promise<Result<Page>> {
  const res = await client.rpc('my_muted', { page_size: size, ...cursorArgs(after) });
  if (!res.ok) return res;
  return ok(page(listed(res.value.map((r) => ({ ...r, since: r.muted_at }))), size));
}

export async function getRelationship(
  client: Client,
  actorId: string,
): Promise<Result<Relationship>> {
  const res = await client.rpc('relationship', { actor: actorId });
  if (!res.ok) return res;
  const row = res.value[0];
  return ok(
    row
      ? {
          following: row.following ?? false,
          followedBy: row.followed_by ?? false,
          blocking: row.blocking ?? false,
          muting: row.muting ?? false,
          // A server without the column refuses no mute.
          canMute: row.can_mute ?? true,
        }
      : NO_RELATIONSHIP,
  );
}

export type FollowCounts = { followers: number; following: number };

/**
 * How many follow `actorId` and how many it follows, as the caller's lists
 * show them. `not_found` when the profile is unavailable: a block either way,
 * or the actor left.
 */
export async function getFollowCounts(
  client: Client,
  actorId: string,
): Promise<Result<FollowCounts>> {
  const res = await client.rpc('follow_counts', { actor: actorId });
  if (!res.ok) return res;
  const row = res.value[0];
  return row
    ? ok({ followers: row.followers ?? 0, following: row.following ?? 0 })
    : err('not_found');
}
