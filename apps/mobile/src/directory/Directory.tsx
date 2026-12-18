// The directory (K80): Creole organizations and businesses by name, a type
// filter, a name search that runs as the member types, and Show more after a
// full page. A row opens the page. A page edit reads the list again.
import { listOrganizations, listOrganizationTypes, type OrganizationCard } from '@kv/actors';
import { organizationTypeLabel } from '@kv/actors/native';
import type { Client } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, ErrorState, Input, ListRow, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { usePagesVersion } from '@/actor/changed';

type Props = { client: Client | null; onOpenPage: (id: string) => void };

/** How long after the last key the search runs. */
const SEARCH_DELAY_MS = 300;

/** A page of results and the filter they answer. */
type List = { key: string; items: OrganizationCard[]; next: string | null };

export function Directory({ client, onOpenPage }: Props) {
  const [types, setTypes] = useState<string[]>([]);
  const [type, setType] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A page edited on the edit screen may have a new name or type.
  const pagesVersion = usePagesVersion();
  // Only the newest request may change the list.
  const latest = useRef(0);
  const key = `${type ?? ''}|${search.trim()}`;

  useEffect(() => {
    if (!client) return;
    void listOrganizationTypes(client).then((res) => res.ok && setTypes(res.value));
  }, [client]);

  useEffect(() => {
    if (!client) return;
    const run = ++latest.current;
    const filter = { type, search };
    const timer = setTimeout(
      () => {
        void listOrganizations(client, filter).then((res) => {
          if (run !== latest.current) return;
          setError(res.ok ? null : res.code);
          setList(res.ok ? { key, ...res.value } : null);
        });
      },
      search === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [client, type, search, key, attempt, pagesVersion]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;

  const loadMore = async () => {
    if (!list?.next) return;
    const run = latest.current;
    setMore(true);
    const res = await listOrganizations(client, { type, search }, list.next);
    setMore(false);
    if (run !== latest.current) return;
    if (!res.ok) return setError(res.code);
    setError(null);
    setList({ key: list.key, items: [...list.items, ...res.value.items], next: res.value.next });
  };

  return (
    <View className="gap-3">
      <Input
        testID="directory-search"
        label={term('screens.directory.search')}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
        returnKeyType="search"
      />
      <View
        className="flex-row flex-wrap gap-2"
        accessibilityRole="radiogroup"
        accessibilityLabel={shownLabel(term('screens.directory.type'))}
      >
        {[null, ...types].map((code) => (
          <Chip
            key={code ?? 'all'}
            testID={`directory-type-${code ?? 'all'}`}
            role="radio"
            label={code ? organizationTypeLabel(code) : term('screens.directory.allTypes')}
            selected={type === code}
            onPress={() => setType(code)}
          />
        ))}
      </View>
      {error && !list ? (
        <ErrorState
          title={errorText(error)}
          retryLabel={term('app.error.retry')}
          onRetry={() => setAttempt((a) => a + 1)}
        />
      ) : !list ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : list.items.length === 0 ? (
        <Text tone="muted" className="py-4 text-center">
          <ShownText
            value={term(search.trim() ? 'screens.directory.noMatch' : 'screens.directory.none')}
          />
        </Text>
      ) : (
        list.items.map((o) => (
          <ListRow
            key={o.id}
            variant="card"
            title={o.name}
            subtitle={organizationTypeLabel(o.organizationType)}
            onPress={() => onOpenPage(o.id)}
          />
        ))
      )}
      {list && error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {list?.next && list.key === key ? (
        <Button
          testID="directory-more"
          variant="secondary"
          label={term('screens.directory.more')}
          disabled={more}
          onPress={() => void loadMore()}
        />
      ) : null}
    </View>
  );
}
