// The Events screen (K83): upcoming events, soonest first, all or only online
// or in-person ones. Times are in the phone's zone. An event opens its screen.
// Create an event (K84) opens the form; a new `version` reads the list again.
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { softShadow } from '@kv/ui';
import { Badge, Button, Chip, EmptyState, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';

import { eventTimes, useEvents, type CommunityEvent, type EventMode } from '../index';
import { DatePill, whereText } from './EventParts';

export type EventListProps = {
  client: Client | null;
  onOpenEvent: (event: CommunityEvent) => void;
  /** Opens the form to create an event; no button without it. */
  onCreate?: () => void;
  /** A new value (an event just made) reads the list again from the top. */
  version?: unknown;
};

const TITLE = term('screens.events.title');
const MODES: { mode: EventMode | null; label: TermRef }[] = [
  { mode: null, label: term('screens.events.all') },
  { mode: 'online', label: term('screens.events.online') },
  { mode: 'in_person', label: term('screens.events.inPerson') },
];

function Row({ event, onOpen }: { event: CommunityEvent; onOpen: () => void }) {
  const { day, hours } = eventTimes(event);
  const where = whereText(event);
  const going = t('screens.events.going', { count: event.goingCount });
  const cancelled = event.state === 'cancelled';
  const label = [event.title, cancelled && t('screens.events.cancelled'), day, hours, where, going]
    .filter(Boolean)
    .join('. ');
  return (
    <Pressable
      testID="event-row"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onOpen}
      className="min-h-touch min-w-touch rounded-row bg-card dark:bg-card-dark mx-3 flex-row gap-3 p-3 active:scale-[0.99]"
      style={softShadow}
    >
      <DatePill event={event} />
      <View className="min-w-0 flex-1 gap-1">
        {cancelled ? (
          <Badge label={term('screens.events.cancelled')} className="self-start" />
        ) : null}
        <Text
          variant="title"
          // a11y-allow-line-cut: event row title; the row opens the event, which shows it in full
          numberOfLines={2}
        >
          {event.title}
        </Text>
        <Text tone="muted">{hours}</Text>
        {where ? (
          <Text
            tone="muted"
            // a11y-allow-line-cut: event row place; the row opens the event, which shows it in full
            numberOfLines={1}
          >
            {where}
          </Text>
        ) : null}
        <Text variant="caption" tone="muted">
          {going}
        </Text>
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

function Events({ client, onOpenEvent, onCreate, version }: EventListProps & { client: Client }) {
  const [mode, setMode] = useState<EventMode | null>(null);
  const list = useEvents(client, mode);
  const { items, refresh } = list;
  const seen = useRef(version);
  // Only a new value reads again: a notice cleared (no value) leaves the list as it is.
  useEffect(() => {
    if (version == null || seen.current === version) return;
    seen.current = version;
    void refresh();
  }, [version, refresh]);

  const header = (
    <View className="gap-3 pb-3">
      <View className="flex-row flex-wrap items-center gap-2 px-4 pt-2">
        <Text
          variant="display"
          accessibilityRole="header"
          accessibilityLabel={shownLabel(TITLE)}
          className="flex-1"
        >
          <ShownText value={TITLE} />
        </Text>
        {onCreate ? (
          <Button
            testID="events-create"
            variant="secondary"
            label={term('screens.events.create')}
            onPress={onCreate}
          />
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="radiogroup"
        accessibilityLabel={t('screens.events.modes')}
        contentContainerClassName="gap-2 px-4 py-1"
      >
        {MODES.map((m) => (
          <Chip
            key={m.mode ?? 'all'}
            role="radio"
            label={m.label}
            selected={mode === m.mode}
            onPress={() => setMode(m.mode)}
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
      title={term(mode ? 'screens.events.emptyMode' : 'screens.events.empty.title')}
      body={mode ? undefined : term('screens.events.empty.body')}
    />
  );

  const footer =
    items.length > 0 && list.error && list.failedMore ? (
      <LoadError code={list.error} onRetry={() => void list.loadMore()} />
    ) : list.hasMore && items.length > 0 ? (
      <ActivityIndicator className="py-4" accessibilityLabel={t('screens.events.loadMore')} />
    ) : undefined;

  return (
    <FlatList
      testID="events-list"
      data={items}
      keyExtractor={(e) => e.id}
      renderItem={({ item }) => <Row event={item} onOpen={() => onOpenEvent(item)} />}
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

export function EventList({ client, ...props }: EventListProps) {
  return client ? (
    <Events client={client} {...props} />
  ) : (
    <EmptyState title={errorText('unavailable')} />
  );
}
