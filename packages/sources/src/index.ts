// Sources: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Articles (K73): metadata for outside pieces (Jou Jòrdi), each with the post
// its source's page published for it. The body is never stored: an article
// links out to `url`. Section names are the source's own data; the app keeps
// only the codes.
import { err, ok, type Client, type Result } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

/** The section codes the server stores (sources config maps the source's names to them). */
export type SectionCode = 'news' | 'press' | 'literature' | 'music' | 'podcast' | 'recipe';

export const SECTION_CODES: readonly SectionCode[] = [
  'news',
  'press',
  'literature',
  'music',
  'podcast',
  'recipe',
];

export const isSectionCode = (v: unknown): v is SectionCode =>
  SECTION_CODES.includes(v as SectionCode);

/** One article; `postId` opens its post, where members comment and react. */
export type Article = {
  id: string;
  postId: string;
  sourceKey: string;
  headline: string;
  teaser: string | null;
  author: string | null;
  publishedAt: string;
  imageUrl: string | null;
  /** Null when the source gave no section or one this build doesn't know. */
  section: SectionCode | null;
  url: string;
};

/** A page of articles, newest first. `nextCursor` is null on the last page. */
export type ArticlePage = { items: Article[]; nextCursor: string | null };

type ArticleRow = {
  article_id: string | null;
  post_id: string | null;
  source_key: string | null;
  headline: string | null;
  teaser: string | null;
  author: string | null;
  published_at: string | null;
  image_url: string | null;
  section_code: string | null;
  url: string | null;
  next_cursor: string | null;
};

const HTTPS = /^https?:\/\/\S+$/;

function articleFromRow(r: ArticleRow): Article | null {
  if (!r.article_id || !r.post_id || !r.source_key || !r.headline || !r.published_at) return null;
  if (!r.url || !HTTPS.test(r.url)) return null;
  return {
    id: r.article_id,
    postId: r.post_id,
    sourceKey: r.source_key,
    headline: r.headline,
    teaser: r.teaser,
    author: r.author,
    publishedAt: r.published_at,
    imageUrl: r.image_url && HTTPS.test(r.image_url) ? r.image_url : null,
    section: isSectionCode(r.section_code) ? r.section_code : null,
    url: r.url,
  };
}

/**
 * A page of articles, newest first, of one section or of all. Pass the
 * previous page's `nextCursor` to carry on. Articles whose post a moderator
 * hid are left out by the server. Refusals come back as codes: `invalid` (a
 * bad cursor), `not_active` or `rules_not_accepted`, `unauthenticated`.
 */
export async function listArticles(
  client: Client,
  section?: SectionCode | null,
  cursor?: string | null,
): Promise<Result<ArticlePage>> {
  const res = await client.rpc('list_articles', {
    ...(section ? { section } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const rows = res.value as ArticleRow[];
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const nextCursor = rows[rows.length - 1]?.next_cursor ?? null;
  return ok({ items: rows.flatMap((r) => articleFromRow(r) ?? []), nextCursor });
}

/** The link out to the source's subscription page (US-36); `not_found` when none is set. */
export async function getSubscribeUrl(client: Client): Promise<Result<string>> {
  const res = await client.rpc('get_subscribe_url', {});
  if (!res.ok) return res;
  const url: unknown = res.value;
  return typeof url === 'string' && /^https:\/\/\S+$/.test(url) ? ok(url) : err('not_found');
}

/** An article as a screen shows it: what an article post's preview also holds. */
export type ArticleSummary = Omit<Article, 'sourceKey'>;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * The article an article post's subject preview describes (the server stores
 * the article's metadata there); null for a preview it cannot show.
 */
export function articleFromPreview(
  postId: string,
  articleId: string,
  preview: unknown,
): ArticleSummary | null {
  if (!preview || typeof preview !== 'object') return null;
  const p = preview as Record<string, unknown>;
  const headline = text(p.headline);
  const publishedAt = text(p.published_at);
  const url = text(p.url);
  if (!headline || !publishedAt || !url || !HTTPS.test(url)) return null;
  const image = text(p.image_url);
  return {
    id: articleId,
    postId,
    headline,
    teaser: text(p.teaser),
    author: text(p.author),
    publishedAt,
    imageUrl: image && HTTPS.test(image) ? image : null,
    section: isSectionCode(p.section) ? p.section : null,
    url,
  };
}

/** A section: its code, and the source's own name for it (data, shown as supplied). */
export type Section = { code: SectionCode; name: string };

/** The sections the sources name, in the app's section order; unknown codes are left out. */
export async function listSections(client: Client): Promise<Result<Section[]>> {
  const res = await client.rpc('list_article_sections', {});
  if (!res.ok) return res;
  const names = new Map<unknown, string>();
  for (const r of (res.value ?? []) as { section_code: unknown; name: unknown }[]) {
    const name = text(r.name);
    if (name && !names.has(r.section_code)) names.set(r.section_code, name);
  }
  return ok(
    SECTION_CODES.flatMap((code) => (names.has(code) ? [{ code, name: names.get(code)! }] : [])),
  );
}

// What a load gives once it settles; `fallback` until then and when it fails.
function useLoaded<T>(load: () => Promise<Result<T>>, fallback: T): T {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    let live = true;
    void load().then((res) => live && res.ok && setValue(res.value));
    return () => {
      live = false;
    };
  }, [load]);
  return value;
}

const NO_SECTIONS: Section[] = [];

/** The sections, loaded once; empty until they load or when they fail. */
export const useSections = (client: Client): Section[] =>
  useLoaded(
    useCallback(() => listSections(client), [client]),
    NO_SECTIONS,
  );

/** The subscribe link; null while it loads, when none is set, or when it fails. */
export const useSubscribeUrl = (client: Client): string | null =>
  useLoaded<string | null>(
    useCallback(() => getSubscribeUrl(client), [client]),
    null,
  );

/** A list of articles for a screen. `failedMore`: the failed load was more at the end. */
export type ArticlesState = {
  items: Article[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  failedMore: boolean;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
};

type Loaded = Pick<ArticlesState, 'items' | 'error' | 'failedMore'> & {
  key: string;
  cursor: string | null;
};

/**
 * The articles of one section, or of all: the first page, then more on
 * `loadMore`, and again from the top on `refresh` or a new section. Pass a
 * stable `client`.
 */
export function useArticles(client: Client, section: SectionCode | null): ArticlesState {
  const key = section ?? '';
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
      const res = await listArticles(client, section, from);
      if (ticket !== latest.current) return;
      busy.current = false;
      setRefreshing(false);
      setData((prev) => {
        const base = prev?.key === key ? prev : { key, items: [], cursor: null };
        if (!res.ok) return { ...base, error: res.code, failedMore: from !== null };
        const seen = new Set(from ? base.items.map((a) => a.id) : []);
        const fresh = res.value.items.filter((a) => !seen.has(a.id));
        const items = from ? [...base.items, ...fresh] : fresh;
        return { key, items, cursor: res.value.nextCursor, error: null, failedMore: false };
      });
    },
    [client, section, key],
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
