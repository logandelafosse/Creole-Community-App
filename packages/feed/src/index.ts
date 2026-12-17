// Feed: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Timelines (K50): the server computes each page from what the caller may see;
// this file asks for pages and keeps them for a screen.
import { postFromRow, type Post, type PostRow } from '@kv/content';
import { ok, type Client, type Result } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

/** `group` and `actor` need the group's or actor's id; the others take none. */
export type TimelineKind = 'everyone' | 'following' | 'group' | 'actor';

/** Who wrote a feed item, enough to show their name and picture. */
export type FeedAuthor = {
  actorId: string;
  kind: 'member' | 'page';
  name: string | null;
  avatarMediaId: string | null;
};

/** A post with its author, counts and the caller's reaction. */
export type FeedItem = Post & { author: FeedAuthor };

/** A page of a timeline. `nextCursor` is null on the last page. */
export type TimelinePage = { items: FeedItem[]; nextCursor: string | null };

type TimelineRow = PostRow & {
  author_kind: string | null;
  author_name: string | null;
  author_avatar_media_id: string | null;
  next_cursor: string | null;
};

/**
 * A page of a timeline, newest first. Pass the previous page's `nextCursor`
 * to carry on; the server puts a cursor on the last row only when another
 * page follows. Refusals come back as codes: `invalid` (unknown kind, a
 * missing or extra id, a bad cursor), `not_found` (no such group or actor, or
 * an actor blocked either way), `private_group`, `not_active` or
 * `rules_not_accepted` (the account can't take part yet), `unauthenticated`.
 */
export async function getTimeline(
  client: Client,
  kind: TimelineKind,
  id?: string | null,
  cursor?: string | null,
): Promise<Result<TimelinePage>> {
  const res = await client.rpc('get_timeline', {
    kind,
    ...(id ? { id } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const rows = res.value as TimelineRow[];
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const nextCursor = rows[rows.length - 1]?.next_cursor ?? null;
  const items = rows.flatMap((r): FeedItem[] => {
    const post = postFromRow(r);
    if (!post) return [];
    const author: FeedAuthor = {
      actorId: post.authorActorId,
      kind: r.author_kind === 'page' ? 'page' : 'member',
      name: r.author_name,
      avatarMediaId: r.author_avatar_media_id,
    };
    return [{ ...post, author }];
  });
  return ok({ items, nextCursor });
}

export type TimelineState = {
  items: FeedItem[];
  /** The first page is loading. */
  loading: boolean;
  /** A pull to refresh is loading. */
  refreshing: boolean;
  /** The code of the last failed load, or null. */
  error: string | null;
  /**
   * Which load failed: the first page (nothing to show), a pull to refresh
   * (the old items stay), or more at the end. Null when none did.
   */
  failed: TimelineLoad | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
};

/** The loads a timeline makes: its first page, a refresh from the top, more at the end. */
export type TimelineLoad = 'first' | 'refresh' | 'more';

type Loaded = {
  key: string;
  items: FeedItem[];
  cursor: string | null;
  error: string | null;
  failed: TimelineLoad | null;
};

/**
 * A timeline for a screen: loads the first page, then more on `loadMore`,
 * and starts again from the top on `refresh` or when the timeline changes.
 * Pass a stable `client` (made once, not on each render): a new client
 * counts as a new timeline and loads the first page again.
 */
export function useTimeline(client: Client, kind: TimelineKind, id?: string | null): TimelineState {
  const key = `${kind}/${id ?? ''}`;
  // What has loaded, for which timeline; another timeline's pages count as none.
  const [data, setData] = useState<Loaded | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Each load takes a number; the answer to an older load is dropped.
  const latest = useRef(0);
  const busy = useRef(false);
  const current = data?.key === key ? data : null;

  const fetchPage = useCallback(
    async (from: string | null, load: TimelineLoad) => {
      const append = load === 'more';
      const ticket = ++latest.current;
      busy.current = true;
      const res = await getTimeline(client, kind, id, from);
      if (ticket !== latest.current) return;
      busy.current = false;
      setRefreshing(false);
      setData((prev) => {
        const base: Loaded =
          prev?.key === key ? prev : { key, items: [], cursor: null, error: null, failed: null };
        if (!res.ok) return { ...base, error: res.code, failed: load };
        const seen = new Set(append ? base.items.map((i) => i.id) : []);
        const fresh = res.value.items.filter((i) => !seen.has(i.id));
        // More that loads clears only its own error; a failed refresh stays
        // until a refresh works.
        const kept = append && base.failed !== 'more';
        return {
          key,
          items: append ? [...base.items, ...fresh] : fresh,
          cursor: res.value.nextCursor,
          error: kept ? base.error : null,
          failed: kept ? base.failed : null,
        };
      });
    },
    [client, kind, id, key],
  );

  useEffect(() => {
    void fetchPage(null, 'first');
  }, [fetchPage]);

  const cursor = current?.cursor ?? null;
  const loadMore = useCallback(async () => {
    if (busy.current || !cursor) return;
    await fetchPage(cursor, 'more');
  }, [cursor, fetchPage]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchPage(null, 'refresh');
  }, [fetchPage]);

  return {
    items: current?.items ?? [],
    loading: current === null,
    refreshing,
    error: current?.error ?? null,
    failed: current?.failed ?? null,
    hasMore: cursor !== null,
    loadMore,
    refresh,
  };
}
