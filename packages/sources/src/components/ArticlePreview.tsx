// An article's preview (K76), above its post's comments: on the web, where the
// publisher's site can't be shown inside the app, and on phones until the
// member opens the page. The body is never stored: Read article opens the
// publisher's own page, in the app where the app can show it (onRead), else
// in the browser. A withdrawn story has no page to open.
import type { ContentLanguage } from '@kv/content';
import type { Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Badge, Button, Card, spokenIn, Text } from '@kv/ui/native';

import { sectionName, useSections, type ArticleSummary, type ShownVersion } from '../index';
import { ArticleImage, ArticleLanguages, byline, useOpenLink } from './ArticleParts';

export type ArticlePreviewProps = {
  client: Client;
  article: ArticleSummary;
  /** The version to show, one of the article's (pickVersion). */
  shown: ShownVersion;
  onLanguage: (language: ContentLanguage) => void;
  /** The publisher's name, as its page has it. */
  publisher: string;
  /** Opens the page inside the app. Left out where the app can't show it. */
  onRead?: () => void;
};

export function ArticlePreview(props: ArticlePreviewProps) {
  const { client, article: whole, shown, onLanguage, publisher, onRead } = props;
  const article = { ...whole, ...shown };
  const sections = useSections(client);
  const link = useOpenLink();
  const section = sections.find((s) => s.code === article.section);
  const names = shown.language ?? 'en';
  const spoken = spokenIn(shown.language);

  return (
    <Card testID="article-preview" className="mx-3">
      <ArticleImage article={article} wide />
      <ArticleLanguages article={whole} shown={shown.language} onChange={onLanguage} />
      {section ? <Badge label={sectionName(section, names)} className="self-start" /> : null}
      <Text variant="heading" accessibilityRole="header" {...spoken}>
        {article.headline}
      </Text>
      {article.teaser ? <Text {...spoken}>{article.teaser}</Text> : null}
      <Text variant="caption" tone="muted">
        {byline(article)}
      </Text>
      {whole.withdrawn ? (
        <Text tone="muted">
          <ShownText value={term('screens.article.withdrawn', { publisher })} />
        </Text>
      ) : (
        <Button
          label={term('screens.article.read')}
          accessibilityHint={t(
            onRead ? 'screens.article.readHereHint' : 'screens.article.readHint',
          )}
          onPress={onRead ?? (() => void link.open(article.url))}
          className="self-start"
        />
      )}
      {link.error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(link.error)}
        </Text>
      ) : null}
    </Card>
  );
}
