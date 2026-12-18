// Sources: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Articles (K73): metadata for outside pieces (Jou Jòrdi), each with the post
// its source's page published for it. The body is never stored: an article
// links out to `url`. Section names are the source's own data; the app keeps
// only the codes.
import { err, ok, type Client, type Result } from '@kv/kernel';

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
