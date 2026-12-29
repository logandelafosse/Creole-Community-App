// The News tab (K76): the source's sections, the newest story as the lead,
// then the headlines, each in the app's language where the source prints it
// (pickVersion). Section names are the source's own (data); All and the other
// labels are app text. A story opens on its post's screen (the publisher's page
// on a phone, its preview on the web); Subscribe shows only when a subscribe
// link is set, and opens in the phone's own browser.
import { CONTENT_LANGUAGE_KEYS } from '@kv/content';
import { LanguagePill } from '@kv/content/native';
import type { Client } from '@kv/kernel';
import {
  errorText,
  shownLabel,
  t,
  term,
  useUiLanguage,
  type Shown,
  type UiLanguage,
} from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { softShadow } from '@kv/ui';
import { Badge, Button, Chip, EmptyState, ErrorState, spokenIn, Text } from '@kv/ui/native';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';

import {
  pickVersion,
  sectionName,
  useArticles,
  useSections,
  useSubscribeUrl,
  type Article,
  type ArticleSummary,
  type SectionCode,
} from '../index';
import { ArticleImage, byline, useOpenLink } from './ArticleParts';

export type NewsListProps = {
  client: Client | null;
  onOpenArticle: (article: ArticleSummary) => void;
};

const TITLE = term('screens.news.title');
const LEAD = term('screens.news.lead');
const NO_IMAGE = term('screens.news.noImage');

/** A story as one screen-reader element: its language when not the app's, headline, teaser, byline, and no photo. */
const storyLabel = (a: ArticleSummary, lead: boolean, other: Shown | null) =>
  [lead && LEAD, other, a.headline, a.teaser, byline(a), !a.imageUrl && NO_IMAGE]
    .filter((part): part is Shown => !!part)
    .map(shownLabel)
    .join('. ');

type StoryProps = { article: Article; reader: UiLanguage; lead: boolean; onOpen: () => void };

function Story({ article: whole, reader, lead, onOpen }: StoryProps) {
  const shown = pickVersion(whole, reader);
  const article = { ...whole, ...shown };
  // Named only when it isn't the app's.
  const other =
    shown.language && shown.language !== reader
      ? term(CONTENT_LANGUAGE_KEYS[shown.language])
      : null;
  return (
    <Pressable
      testID={lead ? 'news-lead' : 'news-row'}
      accessibilityRole="button"
      accessibilityLabel={storyLabel(article, lead, other)}
      {...spokenIn(shown.language)}
      onPress={onOpen}
      className={
        lead
          ? 'min-h-touch min-w-touch rounded-card bg-card dark:bg-card-dark mx-3 gap-3 p-4 active:scale-[0.99]'
          : 'min-h-touch min-w-touch rounded-row bg-card dark:bg-card-dark mx-3 flex-row gap-3 p-3 active:scale-[0.99]'
      }
      style={softShadow}
    >
      <ArticleImage article={article} wide={lead} />
      <View className={lead ? 'gap-2' : 'min-w-0 flex-1 gap-1'}>
        {lead ? <Badge label={LEAD} className="self-start" /> : null}
        <Text
          variant={lead ? 'heading' : 'title'}
          // a11y-allow-line-cut: news row headline (the lead is never cut); the row opens the story, on the publisher's page (phones) or in its preview (web), which show it in full
          numberOfLines={lead ? undefined : 3}
        >
          {article.headline}
        </Text>
        {article.teaser ? (
          <Text
            tone={lead ? 'default' : 'muted'}
            // a11y-allow-line-cut: news row teaser (the lead is never cut); the row opens the whole story on a phone, and its preview with the full teaser on the web
            numberOfLines={lead ? undefined : 2}
          >
            {article.teaser}
          </Text>
        ) : null}
        <View className="flex-row flex-wrap items-center gap-2">
          <Text variant="caption" tone="muted" className="shrink">
            {byline(article)}
          </Text>
          {other ? <LanguagePill name={other} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

function LoadError({ code, onRetry }: { code: string; onRetry: () => void }) {
  return (
    <View className="items-center gap-2 px-6 py-4">
      <Text tone="destructive" accessibilityRole="alert" className="text-center">
        {errorText(code)}
      </Text>
      <Button variant="secondary" label={term('app.error.retry')} onPress={onRetry} />
    </View>
  );
}

const Gap = () => <View className="h-3" />;

function News({ client, onOpenArticle }: NewsListProps & { client: Client }) {
  const [section, setSection] = useState<SectionCode | null>(null);
  const reader = useUiLanguage();
  const list = useArticles(client, section);
  const sections = useSections(client);
  const subscribeUrl = useSubscribeUrl(client);
  const link = useOpenLink();
  const { items } = list;

  const subscribe = subscribeUrl ? (
    <Button
      variant="secondary"
      label={term('screens.news.subscribe')}
      accessibilityHint={t('screens.news.subscribeHint')}
      onPress={() => void link.open(subscribeUrl)}
    />
  ) : undefined;

  const header = (
    <View className="gap-3 pb-3">
      <View className="flex-row items-center gap-2 px-4 pt-2">
        <Text
          variant="display"
          accessibilityRole="header"
          accessibilityLabel={shownLabel(TITLE)}
          className="flex-1"
        >
          <ShownText value={TITLE} />
        </Text>
        {subscribe}
      </View>
      {link.error ? (
        <Text tone="destructive" accessibilityRole="alert" className="px-4">
          {errorText(link.error)}
        </Text>
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="radiogroup"
        accessibilityLabel={t('screens.news.sections')}
        contentContainerClassName="gap-2 px-4 py-1"
      >
        {[
          { code: null, name: term('screens.news.all') },
          ...sections.map((s) => ({ code: s.code, name: sectionName(s, reader) })),
        ].map((s) => (
          <Chip
            key={s.code ?? 'all'}
            role="radio"
            label={s.name}
            selected={section === s.code}
            onPress={() => setSection(s.code)}
          />
        ))}
      </ScrollView>
      {items.length > 0 && list.error && !list.failedMore ? (
        <LoadError code={list.error} onRetry={() => void list.refresh()} />
      ) : null}
    </View>
  );

  const empty = list.loading ? (
    <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />
  ) : list.error ? (
    <ErrorState
      title={errorText(list.error)}
      retryLabel={term('app.error.retry')}
      onRetry={() => void list.refresh()}
    />
  ) : (
    <EmptyState
      title={term(section ? 'screens.news.emptySection' : 'screens.news.empty.title')}
      body={section ? undefined : term('screens.news.empty.body')}
    />
  );

  const footer =
    items.length > 0 && list.error && list.failedMore ? (
      <LoadError code={list.error} onRetry={() => void list.loadMore()} />
    ) : list.hasMore && items.length > 0 ? (
      <ActivityIndicator className="py-4" accessibilityLabel={t('screens.news.loadMore')} />
    ) : undefined;

  return (
    <FlatList
      testID="news-list"
      data={items}
      keyExtractor={(a) => a.id}
      renderItem={({ item, index }) => (
        <Story
          article={item}
          reader={reader}
          lead={index === 0}
          onOpen={() => onOpenArticle(item)}
        />
      )}
      ItemSeparatorComponent={Gap}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      contentContainerStyle={{ paddingBottom: 24 }}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (!list.failedMore && list.hasMore) void list.loadMore();
      }}
      refreshing={list.refreshing}
      onRefresh={() => void list.refresh()}
    />
  );
}

export function NewsList({ client, ...props }: NewsListProps) {
  return client ? (
    <News client={client} {...props} />
  ) : (
    <EmptyState title={errorText('unavailable')} />
  );
}
