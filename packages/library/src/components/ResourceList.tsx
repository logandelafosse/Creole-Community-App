// The Library tab (K79): search, language and type filters and the resources,
// with a one-tap entry to the learning resources (US-44), which filter by
// language too. Titles and descriptions are Nouzòt's own data; type and
// language names and the rest are app text.
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { softShadow } from '@kv/ui';
import { Button, Chip, EmptyState, ErrorState, Input, ScreenTop, Text } from '@kv/ui/native';
import { Fragment, useEffect, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';

import {
  LIBRARY_LANGUAGES,
  RESOURCE_TYPES,
  resourceFormat,
  useResources,
  type LibraryLanguage,
  type Resource,
  type ResourceFilter,
  type ResourceType,
} from '../index';
import { formatLabel, languageLabel, ResourceImage, typeLabel } from './ResourceParts';

type OpenProps = { client: Client | null; onOpenResource: (resource: Resource) => void };
export type LibraryListProps = OpenProps & { onOpenLearning: () => void };
export type LearningListProps = OpenProps & { onBack: () => void };

/** A resource's type, then its languages, as labels. */
const kinds = (r: Resource): Shown[] => [
  ...(r.type ? [typeLabel(r.type)] : []),
  ...r.languages.map(languageLabel),
];

/**
 * A resource as one screen-reader element: title, type, languages, what its
 * icon shows when the type doesn't say it, and description.
 */
const rowLabel = (r: Resource) =>
  [
    r.title,
    ...kinds(r),
    r.type && r.type !== 'learning' ? null : formatLabel(resourceFormat(r)),
    r.description,
  ]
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
        {kinds(resource).length > 0 ? (
          <Text variant="caption" tone="muted">
            {kinds(resource).map((label, i) => (
              <Fragment key={i}>
                {i > 0 ? ' · ' : null}
                <ShownText value={label} />
              </Fragment>
            ))}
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

type ChipRowProps<Code extends string> = {
  label: string;
  /** The first chip, which shows every resource. */
  all: Shown;
  codes: readonly Code[];
  labelOf: (code: Code) => Shown;
  value: Code | null;
  onChange: (code: Code | null) => void;
};

/** One row of filter chips: all, or one code. */
function ChipRow<Code extends string>(props: ChipRowProps<Code>) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      className="-mx-4"
      contentContainerClassName="gap-2 px-4 py-1"
    >
      {[null, ...props.codes].map((code) => (
        <Chip
          key={code ?? 'all'}
          role="radio"
          label={code ? props.labelOf(code) : props.all}
          selected={props.value === code}
          onPress={() => props.onChange(code)}
        />
      ))}
    </ScrollView>
  );
}

type LanguageChipsProps = Pick<ChipRowProps<LibraryLanguage>, 'value' | 'onChange'>;

const LanguageChips = (props: LanguageChipsProps) => (
  <ChipRow
    label={t('screens.library.languages.label')}
    all={term('screens.library.languages.all')}
    codes={LIBRARY_LANGUAGES}
    labelOf={languageLabel}
    {...props}
  />
);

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
      // iOS; the Library tab makes the room on Android (KeyboardRoom).
      automaticallyAdjustKeyboardInsets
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
  const [language, setLanguage] = useState<LibraryLanguage | null>(null);
  // The search follows the box once typing pauses, or at once on the search key.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const clear = () => {
    setText('');
    setSearch('');
    setType(null);
    setLanguage(null);
  };
  const filtered = type !== null || language !== null || search.trim() !== '';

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
      <LanguageChips value={language} onChange={setLanguage} />
      <ChipRow
        label={t('screens.library.types.label')}
        all={term('screens.library.types.all')}
        codes={RESOURCE_TYPES}
        labelOf={typeLabel}
        value={type}
        onChange={setType}
      />
    </View>
  );

  // Only a language is chosen: nothing was searched, so it says the language has none.
  const languageOnly = language !== null && type === null && search.trim() === '';
  const empty = languageOnly ? (
    <EmptyState
      title={term('screens.library.languages.empty')}
      action={{ label: term('screens.library.languages.all'), onPress: clear }}
    />
  ) : filtered ? (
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
      filter={{ kind: 'search', type, language, search }}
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

/** The learning resources (US-44), in one language or all, opened from the Library tab. */
export function LearningList({ client, onOpenResource, onBack }: LearningListProps) {
  const [language, setLanguage] = useState<LibraryLanguage | null>(null);
  if (!client) return unavailable;
  const header = (
    <View className="gap-2">
      <ScreenTop title={LEARN} onBack={onBack} backLabel={term('screens.library.back')} />
      <Text tone="muted" className="px-4">
        <ShownText value={LEARN_BODY} />
      </Text>
      <View className="px-4">
        <LanguageChips value={language} onChange={setLanguage} />
      </View>
    </View>
  );
  const empty = language ? (
    <EmptyState
      title={term('screens.library.learn.noneInLanguage')}
      action={{ label: term('screens.library.languages.all'), onPress: () => setLanguage(null) }}
    />
  ) : (
    <EmptyState title={term('screens.library.learn.empty')} />
  );
  return (
    <Resources
      client={client}
      filter={{ kind: 'learning', language }}
      header={header}
      empty={empty}
      onOpenResource={onOpenResource}
    />
  );
}
