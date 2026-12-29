// The Community tab's groups (K55): every group by name, a search that runs
// as the member types, and Show more after a full page. Private groups are
// listed too, with their card only; the group page says what a member may do.
import { searchGroups, type Cursor, type GroupCard } from '@kv/groups';
import { GroupRow } from '@kv/groups/native';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, ErrorState, FormScroll, Input, ListRow, Text } from '@kv/ui/native';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useGroupsVersion } from './changed';

import { useAvatarUrls } from '@/media/avatars';

type Props = {
  client: Client | null;
  onOpenGroup: (id: string) => void;
  onEvents: () => void;
  /** Opens the directory of organizations (K80). */
  onDirectory?: () => void;
  /** Opens Find people, members by what they do for work. */
  onPeople?: () => void;
  /** Opens Start a group (K56), which says so when I may not. */
  onStartGroup: () => void;
};

/** How long after the last key the search runs. */
const SEARCH_DELAY_MS = 300;

/** A page of results and the search they answer. */
type List = { term: string; items: GroupCard[]; next: Cursor | null };

function Groups({ client, onOpenGroup }: { client: Client; onOpenGroup: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A join or leave on a group page reads the list again.
  const changes = useGroupsVersion();
  // Only the newest search may change the list.
  const latest = useRef(0);
  const photo = useAvatarUrls(client, list?.items.map((g) => g.photoMediaId) ?? []);

  useEffect(() => {
    const run = ++latest.current;
    const query = search.trim();
    const timer = setTimeout(
      () => {
        void searchGroups(client, query).then((res) => {
          if (run !== latest.current) return;
          setError(res.ok ? null : res.code);
          setList(res.ok ? { term: query, ...res.value } : null);
        });
      },
      search === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [client, search, attempt, changes]);

  const loadMore = useCallback(async () => {
    if (!list?.next) return;
    const run = latest.current;
    setMore(true);
    const res = await searchGroups(client, list.term, list.next);
    setMore(false);
    if (run !== latest.current) return;
    if (!res.ok) return setError(res.code);
    setError(null);
    setList({ term: list.term, items: [...list.items, ...res.value.items], next: res.value.next });
  }, [client, list]);

  return (
    <View className="gap-3">
      <Input
        testID="groups-search"
        label={term('screens.community.search')}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
        returnKeyType="search"
      />
      {error && !list ? (
        <ErrorState
          title={errorText(error)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setError(null);
            setAttempt((a) => a + 1);
          }}
        />
      ) : !list ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : list.items.length === 0 ? (
        <Text tone="muted" className="py-4 text-center">
          <ShownText
            value={term(list.term ? 'screens.community.noMatch' : 'screens.community.none')}
          />
        </Text>
      ) : (
        <View className="-mx-1 gap-3">
          {list.items.map((g) => (
            <GroupRow
              key={g.id}
              group={g}
              photoUri={g.photoMediaId ? photo(g.photoMediaId) : null}
              onOpen={() => onOpenGroup(g.id)}
            />
          ))}
        </View>
      )}
      {list && error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {list?.next && list.term === search.trim() ? (
        <Button
          testID="groups-more"
          variant="secondary"
          label={term('screens.community.moreGroups')}
          disabled={more}
          onPress={() => void loadMore()}
        />
      ) : null}
    </View>
  );
}

export function GroupsBrowser(props: Props) {
  const { client, onOpenGroup, onEvents, onDirectory, onPeople, onStartGroup } = props;
  const title = term('screens.community.title');
  const headerHeight = useContext(HeaderHeightContext);
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <FormScroll
        testID="community-scroll"
        headerHeight={headerHeight}
        contentContainerClassName="gap-4 p-4"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center gap-2">
          <Text
            variant="display"
            accessibilityRole="header"
            accessibilityLabel={shownLabel(title)}
            className="flex-1"
          >
            <ShownText value={title} />
          </Text>
          {onDirectory ? (
            <Button
              testID="community-directory"
              variant="ghost"
              label={term('screens.directory.open')}
              onPress={onDirectory}
            />
          ) : null}
          <Button variant="ghost" label={term('screens.community.openEvents')} onPress={onEvents} />
        </View>
        {onPeople ? (
          <ListRow
            testID="community-people"
            variant="card"
            title={term('screens.people.open')}
            subtitle={term('screens.people.openHint')}
            onPress={onPeople}
          />
        ) : null}
        <View className="flex-row flex-wrap items-center gap-2">
          <Text variant="heading" accessibilityRole="header" className="flex-1">
            <ShownText value={term('screens.community.groupsTitle')} />
          </Text>
          <Button
            testID="groups-start"
            variant="secondary"
            label={term('screens.community.startGroup')}
            onPress={onStartGroup}
          />
        </View>
        {client ? (
          <Groups client={client} onOpenGroup={onOpenGroup} />
        ) : (
          <Text tone="muted">{errorText('unavailable')}</Text>
        )}
      </FormScroll>
    </SafeAreaView>
  );
}
