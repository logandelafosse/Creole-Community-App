import type { ContentLanguage, Post } from '@kv/content';
import { useUiLanguage } from '@kv/localization';
import {
  articleFromPreview,
  pickVersion,
  type ArticleSummary,
  type ShownVersion,
} from '@kv/sources';
import { useMemo, useState } from 'react';

/** The article an article's post is about; null for another post, or a preview it can't show. */
const articleOf = ({ id, subject }: Post): ArticleSummary | null =>
  subject?.type === 'article' ? articleFromPreview(id, subject.id, subject.preview) : null;

/** The post with the headline and language of the version shown; as it is when that has none. */
function withVersion<T extends Post>(post: T, shown: ShownVersion | null): T {
  if (!shown?.language || !post.subject) return post;
  return {
    ...post,
    contentLanguage: shown.language,
    subject: { ...post.subject, preview: { headline: shown.headline } },
  };
}

/**
 * A post as a feed shows it: an article's headline and language are those of
 * the version for the app's language. Other posts, and an article whose server
 * sends no versions, stay as they are.
 */
export function useShownPost<T extends Post>(post: T): T {
  const reader = useUiLanguage();
  return useMemo(() => {
    const article = articleOf(post);
    return withVersion(post, article && pickVersion(article, reader));
  }, [post, reader]);
}

export type Story<T> = {
  article: ArticleSummary;
  shown: ShownVersion;
  /** The post with that version's headline and language. */
  post: T;
  setLanguage: (language: ContentLanguage) => void;
};

/**
 * The article on its own screen, null for any other post. It starts in the
 * version for the app's language and keeps to it until the reader picks
 * another, so that a refresh never puts another page under them.
 */
export function useStory<T extends Post>(post: T | null): Story<T> | null {
  const reader = useUiLanguage();
  const [language, setLanguage] = useState<ContentLanguage | null>(null);
  const article = useMemo(() => post && articleOf(post), [post]);
  if (!post || !article) return null;
  const shown = pickVersion(article, language ?? reader);
  if (!language && shown.language) setLanguage(shown.language);
  return { article, shown, post: withVersion(post, shown), setLanguage };
}
