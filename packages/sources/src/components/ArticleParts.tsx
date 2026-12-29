// Parts the news list, the article preview and the app's article screen share.
import { CONTENT_LANGUAGE_KEYS, type ContentLanguage } from '@kv/content';
import { formatDate, t, term } from '@kv/localization';
import { openExternal } from '@kv/kernel/native';
import { Chip } from '@kv/ui/native';
import { useCallback, useState } from 'react';
import { Image, View } from 'react-native';

import { articleLanguages, type ArticleSummary } from '../index';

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

export type ArticleLanguagesProps = {
  article: ArticleSummary;
  shown: ContentLanguage | null;
  onChange: (language: ContentLanguage) => void;
};

/** The switch between the languages a story is printed in; nothing for a story in one. */
export function ArticleLanguages({ article, shown, onChange }: ArticleLanguagesProps) {
  const languages = articleLanguages(article);
  if (languages.length < 2) return null;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t('screens.article.languages')}
      className="flex-row flex-wrap gap-2"
    >
      {languages.map((l) => (
        <Chip
          key={l}
          testID={`article-language-${l}`}
          role="radio"
          label={term(CONTENT_LANGUAGE_KEYS[l])}
          selected={l === shown}
          onPress={() => onChange(l)}
        />
      ))}
    </View>
  );
}

/** Opens a link in the phone's own browser, outside the app; keeps why it failed. */
export function useOpenLink() {
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async (url: string) => {
    setError(null);
    const res = await openExternal(url);
    if (!res.ok) setError(res.code);
  }, []);
  return { open, error };
}
