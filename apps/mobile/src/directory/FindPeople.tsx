// Find people: members by what they do for work, by name or place, and by
// whether they speak Kouri-Vini. The search runs as the member types, and Show
// more reads on after a full page. A row opens the profile, where Message is.
import { listPeople, type PersonCard, type Profession } from '@kv/actors';
import { PersonRow, ProfessionSheet } from '@kv/actors/native';
import { useRequestGate, type Client } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Button, Chip, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Keyboard, View } from 'react-native';

import { useHiddenPeople } from '@/changes';
import { useAvatarUrls } from '@/media/avatars';
import { useMyProfile } from '@/profile/store';

type Props = { client: Client | null; onOpenPerson: (id: string) => void };

/** How long after the last key the search runs. */
const SEARCH_DELAY_MS = 300;

/** A page of results and the filter they answer. */
type List = { key: string; items: PersonCard[]; next: string | null };

export function FindPeople({ client, onOpenPerson }: Props) {
  const gate = useRequestGate(client);
  const [profession, setProfession] = useState<Profession | null>(null);
  const [speaksKv, setSpeaksKv] = useState(false);
  const [search, setSearch] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The filter whose next page is being read.
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // My own row changes when I save my profile; somebody I block or mute leaves at once.
  const me = useMyProfile();
  const hidden = useHiddenPeople().all;
  const photo = useAvatarUrls(client, list?.items.map((p) => p.avatarMediaId) ?? []);
  const key = `${profession ?? ''}|${speaksKv}|${search.trim()}`;

  useEffect(() => {
    if (!client) return;
    const timer = setTimeout(
      () =>
        void gate.latest(
          'list',
          () => listPeople(client, { profession, speaksKv, search }),
          (res) => {
            setLoadingMore(null);
            setError(res.ok ? null : res.code);
            setList(res.ok ? { key, ...res.value } : null);
          },
        ),
      search === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [client, gate, profession, speaksKv, search, key, attempt, me]);

  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;

  const more = (shown: List, after: string) => {
    setLoadingMore(shown.key);
    setError(null);
    void gate.latest(
      'list',
      () => listPeople(client, { profession, speaksKv, search }, after),
      (res) => {
        setLoadingMore(null);
        if (!res.ok) return setError(res.code);
        setList({
          key: shown.key,
          items: [...shown.items, ...res.value.items],
          next: res.value.next,
        });
      },
    );
  };

  const people = list?.items.filter((p) => !hidden.has(p.id)) ?? [];
  const next = list?.next;
  const filtered = list !== null && list.key !== '|false|';
  return (
    <View className="gap-3">
      <Text tone="muted">
        <ShownText value={term('screens.people.intro')} />
      </Text>
      <Input
        testID="people-search"
        label={term('screens.people.search')}
        value={search}
        onChangeText={setSearch}
        autoCorrect={false}
        returnKeyType="search"
      />
      <View className="flex-row flex-wrap gap-2">
        <Button
          testID="people-profession"
          variant="secondary"
          label={term(profession ? `profile.professions.${profession}` : 'screens.people.anyWork')}
          onPress={() => {
            Keyboard.dismiss();
            setChoosing(true);
          }}
        />
        {profession ? (
          <Button
            testID="people-any-profession"
            variant="ghost"
            label={term('screens.people.anyWork')}
            onPress={() => setProfession(null)}
          />
        ) : null}
        <Chip
          testID="people-speaks-kv"
          label={term('screens.people.speaksKv')}
          selected={speaksKv}
          onPress={() => setSpeaksKv((on) => !on)}
        />
      </View>
      {error && !list ? (
        <ErrorState
          title={errorText(error)}
          retryLabel={term('app.error.retry')}
          onRetry={() => setAttempt((a) => a + 1)}
        />
      ) : !list ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : people.length === 0 && !next ? (
        <Text tone="muted" className="py-4 text-center" accessibilityLiveRegion="polite">
          <ShownText value={term(filtered ? 'screens.people.noMatch' : 'screens.people.none')} />
        </Text>
      ) : (
        people.map((p) => (
          <PersonRow
            key={p.id}
            person={p}
            photoUri={p.avatarMediaId ? photo(p.avatarMediaId) : null}
            onOpen={() => onOpenPerson(p.id)}
          />
        ))
      )}
      {list && error ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(error)}
        </Text>
      ) : null}
      {list && next && list.key === key ? (
        <Button
          testID="people-more"
          variant="secondary"
          label={term('screens.people.more')}
          disabled={loadingMore === key}
          onPress={() => more(list, next)}
        />
      ) : null}
      <ProfessionSheet
        open={choosing}
        onClose={() => setChoosing(false)}
        title={term('screens.people.choose')}
        selected={profession ? [profession] : []}
        onPress={(code) => {
          setProfession(code);
          setChoosing(false);
        }}
        single
        closeLabel={term('screens.people.close')}
      />
    </View>
  );
}
