// Library: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Resources (K77): Nouzòt's catalog of books, learning material, podcasts, videos
// and music, each a link out. Titles and descriptions are Nouzòt's own data, shown
// as supplied. The server stores type codes only; labels are catalog keys (K79).
import { err, ok, type Client, type Result } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

export { isPodcast, playableMedia, type PlayableMedia } from './media';
export { spotifyMedia, type SpotifyMedia } from './spotify';
export { youtubeMedia, type YouTubeMedia } from './youtube';

/** The resource type codes the server stores. */
export type ResourceType = 'book' | 'learning' | 'podcast' | 'video' | 'music';

export const RESOURCE_TYPES: readonly ResourceType[] = [
  'book',
  'learning',
  'podcast',
  'video',
  'music',
];

export const isResourceType = (v: unknown): v is ResourceType =>
  RESOURCE_TYPES.includes(v as ResourceType);

/** The Louisiana languages a resource can teach, be in or be about, as the server's codes. */
export type LibraryLanguage = 'kouri_vini' | 'louisiana_french' | 'louisiana_spanish';

export const LIBRARY_LANGUAGES: readonly LibraryLanguage[] = [
  'kouri_vini',
  'louisiana_french',
  'louisiana_spanish',
];

export const isLibraryLanguage = (v: unknown): v is LibraryLanguage =>
  LIBRARY_LANGUAGES.includes(v as LibraryLanguage);

/** What a person gets when they open a resource, which its icon shows. */
export type ResourceFormat = 'book' | 'document' | 'video' | 'audio' | 'music' | 'website';

// Hosts that serve one format whatever the page; a .pdf address is a document anywhere.
const HOST_FORMATS: readonly [RegExp, ResourceFormat][] = [
  [/^(www\.|m\.)?(youtube\.com|youtu\.be|vimeo\.com)$/, 'video'],
  [/^(podcasts\.apple\.com|(www\.)?soundcloud\.com|open\.spotify\.com)$/, 'audio'],
  [/^((www\.)?scribd\.com|docs\.google\.com|drive\.google\.com)$/, 'document'],
];

/**
 * A resource's format. The type settles books, podcasts, videos and music; a
 * learning resource can be any of them, so its link does, and a page is a website.
 */
export function resourceFormat({ type, url }: Pick<Resource, 'type' | 'url'>): ResourceFormat {
  if (type === 'podcast') return 'audio';
  if (type && type !== 'learning') return type;
  const [, host = '', path = ''] = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url) ?? [];
  if (/\.pdf$/i.test(path)) return 'document';
  return HOST_FORMATS.find(([hosts]) => hosts.test(host.toLowerCase()))?.[1] ?? 'website';
}

/** One resource. `postId` opens the post that announced it, when there is one the member may see. */
export type Resource = {
  id: string;
  /** Null when the server sent a type this build doesn't know. */
  type: ResourceType | null;
  /** The languages it teaches, is in or is about; codes this build doesn't know are left out. */
  languages: LibraryLanguage[];
  title: string;
  description: string | null;
  url: string;
  imageUrl: string | null;
  postId: string | null;
};

/** A page of resources in title order. `nextCursor` is null on the last page. */
export type ResourcePage = { items: Resource[]; nextCursor: string | null };

export type ResourceQuery = {
  type?: ResourceType | null;
  language?: LibraryLanguage | null;
  /** Matched in titles and descriptions, ignoring case and accents. */
  search?: string | null;
  cursor?: string | null;
};

type ResourceRow = {
  resource_id: string | null;
  type_code: string | null;
  title: string | null;
  description: string | null;
  url: string | null;
  image_url: string | null;
  post_id: string | null;
  languages?: string[] | null;
  next_cursor?: string | null;
};

const HTTPS = /^https?:\/\/\S+$/;

function resourceFromRow(r: ResourceRow): Resource | null {
  if (!r.resource_id || !r.title || !r.url || !HTTPS.test(r.url)) return null;
  return {
    id: r.resource_id,
    type: isResourceType(r.type_code) ? r.type_code : null,
    languages: (r.languages ?? []).filter(isLibraryLanguage),
    title: r.title,
    description: r.description,
    url: r.url,
    imageUrl: r.image_url && HTTPS.test(r.image_url) ? r.image_url : null,
    postId: r.post_id,
  };
}

function toPage(rows: ResourceRow[]): ResourcePage {
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const nextCursor = rows[rows.length - 1]?.next_cursor ?? null;
  return { items: rows.flatMap((r) => resourceFromRow(r) ?? []), nextCursor };
}

/**
 * A page of resources in title order, of one type or all, of one language or
 * all, matching a search or not. Pass the previous page's `nextCursor` to carry
 * on. Refusals come back as codes: `invalid` (a bad cursor, type or language), `not_active` or
 * `rules_not_accepted`, `unauthenticated`.
 */
export async function searchResources(
  client: Client,
  query: ResourceQuery = {},
): Promise<Result<ResourcePage>> {
  const search = query.search?.trim();
  const res = await client.rpc('search_resources', {
    ...(query.type ? { type: query.type } : {}),
    ...(query.language ? { language: query.language } : {}),
    ...(search ? { search } : {}),
    ...(query.cursor ? { cursor: query.cursor } : {}),
  });
  if (!res.ok) return res;
  return ok(toPage(res.value as ResourceRow[]));
}

/** The learning resources (US-44) of one language or all, a page at a time, in title order. */
export async function listLearningResources(
  client: Client,
  query: Pick<ResourceQuery, 'language' | 'cursor'> = {},
): Promise<Result<ResourcePage>> {
  const res = await client.rpc('list_learning_resources', {
    ...(query.language ? { language: query.language } : {}),
    ...(query.cursor ? { cursor: query.cursor } : {}),
  });
  if (!res.ok) return res;
  return ok(toPage(res.value as ResourceRow[]));
}

/** One resource; `not_found` when there is none. */
export async function getResource(client: Client, id: string): Promise<Result<Resource>> {
  const res = await client.rpc('get_resource', { resource: id });
  if (!res.ok) return res;
  const row = (res.value as ResourceRow[])[0];
  const resource = row ? resourceFromRow(row) : null;
  return resource ? ok(resource) : err('not_found');
}

/** What a list shows, in one language or all: a search, of one type or all, or the learning resources (US-44). */
export type ResourceFilter = { language: LibraryLanguage | null } & (
  { kind: 'search'; type: ResourceType | null; search: string } | { kind: 'learning' }
);

/** A list of resources for a screen. `failedMore`: the failed load was more at the end. */
export type ResourcesState = {
  items: Resource[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  failedMore: boolean;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
};

type Loaded = Pick<ResourcesState, 'items' | 'error' | 'failedMore'> & {
  key: string;
  cursor: string | null;
};

/**
 * The resources a filter gives: the first page, then more on `loadMore`, and
 * again from the top on `refresh` or a new filter. Pass a stable `client`.
 */
export function useResources(client: Client, filter: ResourceFilter): ResourcesState {
  const learning = filter.kind === 'learning';
  const type = filter.kind === 'search' ? filter.type : null;
  const search = filter.kind === 'search' ? filter.search.trim() : '';
  const language = filter.language;
  const key = `${language ?? ''}|${learning ? 'learning' : `${type ?? ''}|${search}`}`;
  const [data, setData] = useState<Loaded | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Each load takes a number; the answer to an older load is dropped.
  const latest = useRef(0);
  const busy = useRef(false);
  const current = data?.key === key ? data : null;

  const fetchPage = useCallback(
    async (from: string | null) => {
      const ticket = ++latest.current;
      busy.current = true;
      const res = learning
        ? await listLearningResources(client, { language, cursor: from })
        : await searchResources(client, { type, language, search, cursor: from });
      if (ticket !== latest.current) return;
      busy.current = false;
      setRefreshing(false);
      setData((prev) => {
        const base = prev?.key === key ? prev : { key, items: [], cursor: null };
        if (!res.ok) return { ...base, error: res.code, failedMore: from !== null };
        const seen = new Set(from ? base.items.map((r) => r.id) : []);
        const fresh = res.value.items.filter((r) => !seen.has(r.id));
        const items = from ? [...base.items, ...fresh] : fresh;
        return { key, items, cursor: res.value.nextCursor, error: null, failedMore: false };
      });
    },
    [client, learning, type, language, search, key],
  );

  useEffect(() => {
    void fetchPage(null);
  }, [fetchPage]);

  const cursor = current?.cursor ?? null;
  const loadMore = useCallback(async () => {
    if (!busy.current && cursor) await fetchPage(cursor);
  }, [cursor, fetchPage]);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchPage(null);
  }, [fetchPage]);

  return {
    items: current?.items ?? [],
    loading: current === null,
    refreshing,
    error: current?.error ?? null,
    failedMore: current?.failedMore ?? false,
    hasMore: cursor !== null,
    loadMore,
    refresh,
  };
}

/** One resource for its screen: neither set while it loads; `error` when it fails. */
export function useResource(client: Client, id: string) {
  const [state, setState] = useState<{ id: string; res: Result<Resource> } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void getResource(client, id).then((res) => live && setState({ id, res }));
    return () => {
      live = false;
    };
  }, [client, id, attempt]);
  const res = state?.id === id ? state.res : null;
  return {
    resource: res?.ok ? res.value : null,
    error: res && !res.ok ? res.code : null,
    retry: () => {
      setState(null);
      setAttempt((n) => n + 1);
    },
  };
}
