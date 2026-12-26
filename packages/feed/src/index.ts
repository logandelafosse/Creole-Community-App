// Feed: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Timelines (K50): the server computes each page from what the caller may see;
// this file asks for pages and keeps them for a screen.
import {
  authorFromRow,
  postFromRow,
  type Author,
  type AuthorRow,
  type Post,
  type PostRow,
} from '@kv/content';
import { ok, type Client, type Result } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

export {
  finishSuggestions,
  getSuggestions,
  setSuggestions,
  suggestionsDue,
  type SuggestedGroup,
  type SuggestedPage,
  type Suggestion,
  type SuggestionRef,
} from './suggestions';

/** `group` and `actor` need the group's or actor's id; the others take none. */
export type TimelineKind = 'everyone' | 'following' | 'group' | 'actor';

/** Who wrote a feed item, enough to show their name and picture. */
export type FeedAuthor = Author;

/** A post with its author, counts and the caller's reaction. */
export type FeedItem = Post & { author: FeedAuthor };

/** A page of a timeline. `nextCursor` is null on the last page. */
export type TimelinePage = { items: FeedItem[]; nextCursor: string | null };

type TimelineRow = PostRow & AuthorRow & { next_cursor: string | null };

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
    return [{ ...post, author: authorFromRow(post.authorActorId, r) }];
  });
  return ok({ items, nextCursor });
}

/** What an edit, or a comment, changes on a loaded post. */
export type PostChange = Partial<
  Pick<Post, 'text' | 'contentLanguage' | 'state' | 'editedAt' | 'commentCount'>
>;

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
  /** Changes a post already loaded, such as one just edited; the next refresh replaces it. */
  update: (id: string, change: PostChange) => void;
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
  // Changes made while a load is out: its answer may be from before them.
  const changes = useRef(new Map<string, PostChange>());
  const current = data?.key === key ? data : null;

  const fetchPage = useCallback(
    async (from: string | null, load: TimelineLoad) => {
      const append = load === 'more';
      const ticket = ++latest.current;
      busy.current = true;
      changes.current.clear();
      const res = await getTimeline(client, kind, id, from);
      if (ticket !== latest.current) return;
      busy.current = false;
      setRefreshing(false);
      const changed = new Map(changes.current);
      setData((prev) => {
        const base: Loaded =
          prev?.key === key ? prev : { key, items: [], cursor: null, error: null, failed: null };
        if (!res.ok) return { ...base, error: res.code, failed: load };
        const seen = new Set(append ? base.items.map((i) => i.id) : []);
        const fresh = res.value.items
          .filter((i) => !seen.has(i.id))
          .map((i) => ({ ...i, ...changed.get(i.id) }));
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

  const update = useCallback((post: string, change: PostChange) => {
    if (busy.current) changes.current.set(post, { ...changes.current.get(post), ...change });
    setData((prev) =>
      prev?.items.some((i) => i.id === post)
        ? { ...prev, items: prev.items.map((i) => (i.id === post ? { ...i, ...change } : i)) }
        : prev,
    );
  }, []);

  return {
    items: current?.items ?? [],
    loading: current === null,
    refreshing,
    error: current?.error ?? null,
    failed: current?.failed ?? null,
    hasMore: cursor !== null,
    loadMore,
    refresh,
    update,
  };
}
