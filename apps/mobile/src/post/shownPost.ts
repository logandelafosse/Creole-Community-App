import type { Post } from '@kv/content';
import { useUiLanguage } from '@kv/localization';
import { articleFromPreview, pickVersion } from '@kv/sources';
import { useMemo } from 'react';

/**
 * A post as a feed shows it: an article's headline and language are those of
 * the version for the app's language. Other posts, and an article whose server
 * sends no versions, stay as they are.
 */
export function useShownPost<T extends Post>(post: T): T {
  const reader = useUiLanguage();
  return useMemo(() => {
    const { id, subject } = post;
    if (subject?.type !== 'article') return post;
    const article = articleFromPreview(id, subject.id, subject.preview);
    const shown = article && pickVersion(article, reader);
    if (!shown?.language) return post;
    return {
      ...post,
      contentLanguage: shown.language,
      subject: { ...subject, preview: { headline: shown.headline } },
    };
  }, [post, reader]);
}
