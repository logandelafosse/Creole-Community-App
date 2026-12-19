// The Library tab (K79): search, type filters and the resources, with a
// one-tap entry to the Kouri-Vini learning resources (US-44). Titles and
// descriptions are Nouzòt's own data; type names and the rest are app text.
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { softShadow } from '@kv/ui';
import { Button, Chip, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';

import {
  RESOURCE_TYPES,
  useResources,
  type Resource,
  type ResourceFilter,
  type ResourceType,
} from '../index';
import { ResourceImage, typeLabel } from './ResourceParts';

type OpenProps = { client: Client | null; onOpenResource: (resource: Resource) => void };
export type LibraryListProps = OpenProps & { onOpenLearning: () => void };
export type LearningListProps = OpenProps & { onBack: () => void };

/** A resource as one screen-reader element: title, type and description. */
const rowLabel = (r: Resource) =>
  [r.title, r.type && typeLabel(r.type), r.description]
    .filter((part): part is Shown => !!part)
    .map(shownLabel)
    .join('. ');

function Row({ resource, onOpen }: { resource: Resource; onOpen: () => void }) {
  return (
    <Pressable
      testID="resource-row"
      accessibilityRole="button"
      accessibilityLabel={rowLabel(resource)}
      onPress={onOpen}
      className="min-h-touch min-w-touch rounded-row bg-card dark:bg-card-dark mx-3 flex-row gap-3 p-3 active:scale-[0.99]"
      style={softShadow}
    >
      <ResourceImage resource={resource} />
      <View className="min-w-0 flex-1 gap-1">
        <Text
          variant="title"
          // a11y-allow-line-cut: resource row title; the row opens the resource, which shows it in full
          numberOfLines={2}
        >
          {resource.title}
        </Text>
        {resource.type ? (
          <Text variant="caption" tone="muted">
            <ShownText value={typeLabel(resource.type)} />
          </Text>
        ) : null}
        {resource.description ? (
          <Text
            tone="muted"
            // a11y-allow-line-cut: resource row summary; the row opens the resource, which shows it in full
            numberOfLines={2}
          >
            {resource.description}
          </Text>
        ) : null}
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

type ListProps = {
  client: Client;
  filter: ResourceFilter;
  header: ReactElement;
  /** What an empty list shows once it has loaded. */
  empty: ReactElement;
  onOpenResource: (resource: Resource) => void;
};

function Resources({ client, filter, header, empty, onOpenResource }: ListProps) {
  const list = useResources(client, filter);
  const { items } = list;
  const top = (
    <View className="gap-3 pb-3">
      {header}
      {items.length > 0 && list.error && !list.failedMore ? (
        <LoadError code={list.error} onRetry={() => void list.refresh()} />
      ) : null}
    </View>
  );
  const none = list.loading ? (
    <ActivityIndicator className="py-10" accessibilityLabel={t('app.loading')} />
  ) : list.error ? (
    <ErrorState
      title={errorText(list.error)}
      retryLabel={term('app.error.retry')}
      onRetry={() => void list.refresh()}
    />
  ) : (
    empty
  );
  const footer =
    items.length > 0 && list.error && list.failedMore ? (
      <LoadError code={list.error} onRetry={() => void list.loadMore()} />
    ) : list.hasMore && items.length > 0 ? (
      <ActivityIndicator className="py-4" accessibilityLabel={t('screens.library.loadMore')} />
    ) : undefined;

  return (
    <FlatList
      testID="resource-list"
      data={items}
      keyExtractor={(r) => r.id}
      renderItem={({ item }) => <Row resource={item} onOpen={() => onOpenResource(item)} />}
      ItemSeparatorComponent={Gap}
      ListHeaderComponent={top}
      ListEmptyComponent={none}
      ListFooterComponent={footer}
      contentContainerClassName="pb-6"
      keyboardShouldPersistTaps="handled"
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (!list.failedMore && list.hasMore) void list.loadMore();
      }}
      refreshing={list.refreshing}
      onRefresh={() => void list.refresh()}
    />
  );
}

const Title = ({ value }: { value: Shown }) => (
  <Text variant="display" accessibilityRole="header" accessibilityLabel={shownLabel(value)}>
    <ShownText value={value} />
  </Text>
);

const LEARN = term('screens.library.learn.title');
const LEARN_BODY = term('screens.library.learn.body');

function Library({
  client,
  onOpenResource,
  onOpenLearning,
}: LibraryListProps & { client: Client }) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<ResourceType | null>(null);
  // The search follows the box once typing pauses, or at once on the search key.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const clear = () => {
    setText('');
    setSearch('');
    setType(null);
  };
  const filtered = type !== null || search.trim() !== '';

  const header = (
    <View className="gap-3 px-4 pt-2">
      <Title value={term('screens.library.title')} />
      <Pressable
        testID="library-learn"
        accessibilityRole="button"
        accessibilityLabel={[LEARN, LEARN_BODY].map(shownLabel).join('. ')}
        onPress={onOpenLearning}
        className="min-h-touch min-w-touch rounded-card bg-accent-soft dark:bg-accent-soft-dark gap-1 p-4 active:scale-[0.99]"
        style={softShadow}
      >
        <Text variant="title">
          <ShownText value={LEARN} />
        </Text>
        <Text>
          <ShownText value={LEARN_BODY} />
        </Text>
      </Pressable>
      <Input
        label={term('screens.library.search')}
        accessibilityHint={t('screens.library.searchHint')}
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => setSearch(text)}
        returnKeyType="search"
        autoCorrect={false}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="radiogroup"
        accessibilityLabel={t('screens.library.types.label')}
        className="-mx-4"
        contentContainerClassName="gap-2 px-4 py-1"
      >
        {[null, ...RESOURCE_TYPES].map((code) => (
          <Chip
            key={code ?? 'all'}
            role="radio"
            label={code ? typeLabel(code) : term('screens.library.types.all')}
            selected={type === code}
            onPress={() => setType(code)}
          />
        ))}
      </ScrollView>
    </View>
  );

  const empty = filtered ? (
    <EmptyState
      title={term('screens.library.noMatch')}
      action={{ label: term('screens.library.clear'), onPress: clear }}
    />
  ) : (
    <EmptyState
      title={term('screens.library.empty.title')}
      body={term('screens.library.empty.body')}
    />
  );

  return (
    <Resources
      client={client}
      filter={{ kind: 'search', type, search }}
      header={header}
      empty={empty}
      onOpenResource={onOpenResource}
    />
  );
}

const unavailable = <EmptyState title={errorText('unavailable')} />;

export function LibraryList({ client, ...props }: LibraryListProps) {
  return client ? <Library client={client} {...props} /> : unavailable;
}

const LEARNING: ResourceFilter = { kind: 'learning' };

/** The Kouri-Vini learning resources (US-44), opened from the Library tab. */
export function LearningList({ client, onOpenResource, onBack }: LearningListProps) {
  if (!client) return unavailable;
  const header = (
    <View className="items-start gap-2 px-4 pt-2">
      <Button variant="ghost" label={term('screens.library.back')} onPress={onBack} />
      <Title value={LEARN} />
      <Text tone="muted">
        <ShownText value={LEARN_BODY} />
      </Text>
    </View>
  );
  return (
    <Resources
      client={client}
      filter={LEARNING}
      header={header}
      empty={<EmptyState title={term('screens.library.learn.empty')} />}
      onOpenResource={onOpenResource}
    />
  );
}
