// Sources: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Articles (K73): metadata for outside pieces (Jou Jòrdi), each with the post
// its source's page published for it. The body is never stored: an article
// links out to `url`. A story its publisher prints in several languages is one
// article with a version per language. Section names are the source's own data.
import { isContentLanguage, type ContentLanguage } from '@kv/content';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

/** A section's code, as the server stores it. New ones come with new feeds, so any code will do. */
export type SectionCode = string;

/** The order of the sections on a server that sends none (before 0165). */
const SECTION_ORDER: readonly SectionCode[] = [
  'news',
  'press',
  'literature',
  'music',
  'podcast',
  'recipe',
];

/** Something per language, for the languages there are. */
export type ByLanguage<T> = Partial<Record<ContentLanguage, T>>;

/** An article as its publisher prints it in one language. */
export type ArticleVersion = {
  headline: string;
  teaser: string | null;
  url: string;
  imageUrl: string | null;
  publishedAt: string;
  /** The publisher's name for the section in this language (data, shown as supplied). */
  sectionName: string | null;
};

/**
 * One article; `postId` opens its post, where members comment and react. Its
 * own headline, teaser, link, picture and date are those of its first
 * language; `pickVersion` gives the ones to show.
 */
export type Article = {
  id: string;
  postId: string;
  sourceKey: string;
  headline: string;
  teaser: string | null;
  author: string | null;
  publishedAt: string;
  imageUrl: string | null;
  /** Null when the source gave no section. */
  section: SectionCode | null;
  url: string;
  /** Empty for an article without a feed, and from a server before 0165. */
  versions: ByLanguage<ArticleVersion>;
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
  versions?: unknown;
};

const WEB_ADDRESS = /^https?:\/\/\S+$/;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

// What `read` makes of each language's value in `raw`; other keys, and values it can't read, are left out.
function byLanguage<T>(raw: unknown, read: (v: unknown) => T | null): ByLanguage<T> {
  const out: ByLanguage<T> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [lang, v] of Object.entries(raw)) {
    const value = read(v);
    if (value !== null && isContentLanguage(lang)) out[lang] = value;
  }
  return out;
}

function versionFrom(raw: unknown): ArticleVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const headline = text(v.headline);
  const publishedAt = text(v.published_at);
  const url = text(v.url);
  if (!headline || !publishedAt || !url || !WEB_ADDRESS.test(url)) return null;
  const image = text(v.image_url);
  return {
    headline,
    teaser: text(v.teaser),
    url,
    imageUrl: image && WEB_ADDRESS.test(image) ? image : null,
    publishedAt,
    sectionName: text(v.section_name),
  };
}

function articleFromRow(r: ArticleRow): Article | null {
  if (!r.article_id || !r.post_id || !r.source_key || !r.headline || !r.published_at) return null;
  if (!r.url || !WEB_ADDRESS.test(r.url)) return null;
  return {
    id: r.article_id,
    postId: r.post_id,
    sourceKey: r.source_key,
    headline: r.headline,
    teaser: r.teaser,
    author: r.author,
    publishedAt: r.published_at,
    imageUrl: r.image_url && WEB_ADDRESS.test(r.image_url) ? r.image_url : null,
    section: text(r.section_code),
    url: r.url,
    versions: byLanguage(r.versions, versionFrom),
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
export type ArticleSummary = Omit<Article, 'sourceKey'> & {
  /** The publisher took the story down (0166): its page is gone, its post and comments stay. */
  withdrawn?: true;
};

/**
 * The article an article post's subject preview describes (the server stores
 * the article's metadata there); null for a preview it cannot show.
 */
export function articleFromPreview(
  postId: string,
  articleId: string,
  preview: unknown,
): ArticleSummary | null {
  // At its top the preview has the fields of a version, those of the first language.
  const main = versionFrom(preview);
  if (!main) return null;
  const { sectionName: _, ...fields } = main;
  const p = preview as Record<string, unknown>;
  return {
    id: articleId,
    postId,
    ...fields,
    author: text(p.author),
    section: text(p.section),
    versions: byLanguage(p.versions, versionFrom),
    ...(p.withdrawn === true ? { withdrawn: true } : {}),
  };
}

// Kouri-Vini first, as on the publisher's own pages.
const SWITCH_ORDER: readonly ContentLanguage[] = ['lou', 'en', 'fr', 'es'];

/** The languages a story can be read in, for a switch between them. */
export const articleLanguages = ({ versions }: Pick<Article, 'versions'>): ContentLanguage[] =>
  SWITCH_ORDER.filter((l) => versions[l]);

/** The version to show; `language` is null when the server didn't say which one it is. */
export type ShownVersion = ArticleVersion & { language: ContentLanguage | null };

/**
 * The version of an article for a member who reads `reader` (the app's
 * language will do: it has the same codes): that one, else the English one,
 * else the one it was first seen in, which is the article's own fields.
 */
export function pickVersion(
  article: Omit<ArticleVersion, 'sectionName'> & { versions: ByLanguage<ArticleVersion> },
  reader: ContentLanguage,
): ShownVersion {
  const { versions, headline, teaser, url, imageUrl, publishedAt } = article;
  // The server copies the first version into the article, so the link says which one it is,
  // unless two versions share it: then the article's own fields are shown, in an unnamed language.
  const linked = (Object.keys(versions) as ContentLanguage[]).filter(
    (l) => versions[l]?.url === url,
  );
  const first = linked.length === 1 ? linked[0] : null;
  for (const language of [reader, 'en', first] as const) {
    const version = language && versions[language];
    if (version) return { ...version, language };
  }
  return { headline, teaser, url, imageUrl, publishedAt, sectionName: null, language: null };
}

/** A section: its code, and the publisher's names for it (data, shown as supplied). */
export type Section = {
  code: SectionCode;
  /** The name to show when `names` lacks the member's language. */
  name: string;
  /** Empty for a source without feeds, and from a server before 0165. */
  names: ByLanguage<string>;
};

/** The section's name for a member who reads `reader`: in that language, else in English. */
export const sectionName = ({ name, names }: Section, reader: ContentLanguage): string =>
  names[reader] ?? names.en ?? name;

/** The sections with a story to read, in the publisher's order. */
export async function listSections(client: Client): Promise<Result<Section[]>> {
  const res = await client.rpc('list_article_sections', {});
  if (!res.ok) return res;
  const rows = (res.value ?? []) as Record<string, unknown>[];
  const sections = rows.flatMap((r): Section[] => {
    const code = text(r.section_code);
    const name = text(r.name);
    return code && name ? [{ code, name, names: byLanguage(r.names, text) }] : [];
  });
  if (rows.some((r) => 'position' in r)) return ok(sections);
  // Codes the app has no place for go last, in the order they came.
  const place = ({ code }: Section) => SECTION_ORDER.indexOf(code) + 1 || SECTION_ORDER.length + 1;
  return ok(sections.sort((a, b) => place(a) - place(b)));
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
