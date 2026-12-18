// Parts the news list and the article preview share.
import { formatDate, t } from '@kv/localization';
import { openExternal } from '@kv/kernel/native';
import { useCallback, useState } from 'react';
import { Image, View } from 'react-native';

import type { ArticleSummary } from '../index';

/** Author and date, as the source gave them. */
export function byline(article: ArticleSummary): string {
  const date = formatDate(new Date(article.publishedAt), 'date');
  return article.author ? `${article.author} · ${date}` : date;
}

/** The article's photo, or the design's sand placeholder, labeled as no photo. */
export function ArticleImage({ article, wide }: { article: ArticleSummary; wide?: boolean }) {
  const frame = wide ? 'aspect-video w-full' : 'h-20 w-20';
  return article.imageUrl ? (
    <Image
      testID={`article-image-${article.id}`}
      source={{ uri: article.imageUrl }}
      className={`rounded-row bg-muted dark:bg-muted-dark ${frame}`}
      accessibilityIgnoresInvertColors
    />
  ) : (
    <View
      testID={`article-image-${article.id}-placeholder`}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('screens.news.noImage')}
      className={`rounded-row border-border bg-muted dark:border-border-dark dark:bg-muted-dark border-2 border-dashed ${frame}`}
    />
  );
}

/** Opens a link in the phone's own browser (never inside the app); keeps why it failed. */
export function useOpenLink() {
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async (url: string) => {
    setError(null);
    const res = await openExternal(url);
    if (!res.ok) setError(res.code);
  }, []);
  return { open, error };
}
