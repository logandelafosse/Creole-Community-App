// An article's preview (K76), on its post's screen above the post's
// comments. Read article opens the source's site in the phone's own browser;
// the body is never shown in the app.
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Badge, Button, Card, Text } from '@kv/ui/native';

import { articleFromPreview, useSections } from '../index';
import { ArticleImage, byline, useOpenLink } from './ArticleParts';

export type ArticlePreviewProps = {
  client: Client;
  postId: string;
  /** The article's id: the post's subject id. */
  subjectId: string;
  /** The post's subject preview, where the server keeps the article's metadata. */
  preview: unknown;
};

/** Nothing shows for a preview that is not an article's. */
export function ArticlePreview({ client, postId, subjectId, preview }: ArticlePreviewProps) {
  const article = articleFromPreview(postId, subjectId, preview);
  const sections = useSections(client);
  const link = useOpenLink();
  if (!article) return null;
  const section = sections.find((s) => s.code === article.section)?.name;

  return (
    <Card testID="article-preview" className="mx-3">
      <ArticleImage article={article} wide />
      {section ? <Badge label={section} className="self-start" /> : null}
      <Text variant="heading" accessibilityRole="header">
        {article.headline}
      </Text>
      {article.teaser ? <Text>{article.teaser}</Text> : null}
      <Text variant="caption" tone="muted">
        {byline(article)}
      </Text>
      <Button
        label={term('screens.article.read')}
        accessibilityHint={t('screens.article.readHint')}
        onPress={() => void link.open(article.url)}
        className="self-start"
      />
      {link.error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(link.error)}
        </Text>
      ) : null}
    </Card>
  );
}
