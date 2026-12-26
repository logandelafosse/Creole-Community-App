// The sign-up suggestions step (K59, US-08): the pages and groups an admin
// picked, in the admin's order, each with one tap to follow or join, then Skip
// or Continue, which finishes the step whatever was tapped. Each tap shows the
// new state; a second press while one is on its way sends nothing. Continue
// shows once any row is followed, joined or requested, in this session or an
// earlier one; finishing waits for every tap on its way.
import { finishSuggestions, getSuggestions, type Suggestion } from '@kv/feed';
import { follow } from '@kv/graph';
import { join } from '@kv/groups';
import { GroupSummary } from '@kv/groups/native';
import { useRequestGate, type Client, type Result } from '@kv/kernel';
import { errorText, shownLabel, t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Avatar, Button, Card, ErrorState, Text } from '@kv/ui/native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Placeholder } from '@/components/Placeholder';
import { groupsChanged } from '@/groups/changed';
import { useAvatarUrls } from '@/media/avatars';

type Props = {
  client: Client | null;
  /** The step is finished (skipped or continued). */
  onDone: () => void;
};

const INTRO = term('screens.gate.suggestions.intro');

const keyOf = (s: Suggestion) => (s.kind === 'page' ? `page:${s.id}` : `group:${s.group.id}`);

/** Whether the member has already acted on this suggestion. */
const chosen = (s: Suggestion) => (s.kind === 'page' ? s.following : s.membership !== 'none');

/** One suggestion after a tap: the state the server answered with. */
function after(s: Suggestion, answer: unknown): Suggestion {
  if (s.kind === 'page') return { ...s, following: true };
  if (answer === 'requested') return { ...s, membership: 'requested' };
  const joined = s.group.myRole === null;
  return {
    ...s,
    membership: s.group.myRole ?? 'member',
    group: {
      ...s.group,
      myRole: s.group.myRole ?? 'member',
      memberCount: s.group.memberCount + (joined ? 1 : 0),
    },
  };
}

function Action({ item, busy, onPress }: { item: Suggestion; busy: boolean; onPress: () => void }) {
  if (item.kind === 'page') {
    return item.following ? (
      <Button variant="secondary" label={term('graph.following')} disabled />
    ) : (
      <Button
        label={term('graph.follow')}
        accessibilityLabel={shownLabel(
          term('screens.gate.suggestions.followNamed', { name: item.name }),
        )}
        disabled={busy}
        onPress={onPress}
      />
    );
  }
  if (item.membership === 'requested') {
    return <Button variant="secondary" label={term('groups.card.requested')} disabled />;
  }
  if (item.membership !== 'none') {
    return <Button variant="secondary" label={term('screens.gate.suggestions.joined')} disabled />;
  }
  const open = item.group.joinPolicy === 'open';
  return (
    <Button
      label={term(open ? 'groups.card.join' : 'groups.card.askToJoin')}
      accessibilityLabel={shownLabel(
        term(open ? 'screens.gate.suggestions.joinNamed' : 'screens.gate.suggestions.askNamed', {
          name: item.group.name,
        }),
      )}
      disabled={busy}
      onPress={onPress}
    />
  );
}

export function Suggestions({ client, onDone }: Props) {
  const [list, setList] = useState<Suggestion[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Rows with a tap on its way, and the last refusal by row.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  // Guards against a second press before the state above re-renders.
  const sending = useRef(new Set<string>());
  const closing = useRef(false);
  const requests = useRequestGate();
  const photo = useAvatarUrls(
    client,
    list?.flatMap((s) => (s.kind === 'group' ? [s.group.photoMediaId] : [])) ?? [],
  );

  useEffect(() => {
    if (!client) return;
    let live = true;
    void getSuggestions(client).then((res) => {
      if (!live) return;
      setLoadError(res.ok ? null : res.code);
      if (res.ok) setList(res.value);
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const mark = (key: string, on: boolean) =>
    setBusy((now) => {
      const next = new Set(now);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  async function tap(item: Suggestion) {
    const key = keyOf(item);
    if (!client || sending.current.has(key)) return;
    sending.current.add(key);
    mark(key, true);
    setErrors(({ [key]: _old, ...rest }) => rest);
    const res: Result<unknown> =
      item.kind === 'page' ? await follow(client, item.id) : await join(client, item.group.id);
    sending.current.delete(key);
    mark(key, false);
    if (!res.ok) {
      setErrors((now) => ({ ...now, [key]: res.code }));
      return;
    }
    if (item.kind === 'group') groupsChanged();
    setList((now) => now?.map((s) => (keyOf(s) === key ? after(s, res.value) : s)) ?? now);
  }

  async function finish() {
    if (closing.current || sending.current.size > 0) return;
    if (!client) return onDone();
    closing.current = true;
    setFinishing(true);
    setFinishError(null);
    // Signed out meanwhile, the screen is gone: the next account's step is its own.
    await requests.latest(
      'finish',
      () => finishSuggestions(client),
      (res) => {
        closing.current = false;
        setFinishing(false);
        if (res.ok) onDone();
        else setFinishError(res.code);
      },
    );
  }

  const skipping = (list?.length ?? 0) > 0 && !list?.some(chosen);

  return (
    <Placeholder title={term('screens.gate.suggestions.title')}>
      <Text accessibilityLabel={shownLabel(INTRO)}>
        <ShownText value={INTRO} />
      </Text>
      {!client ? (
        <Text tone="muted">{errorText('unavailable')}</Text>
      ) : loadError && !list ? (
        <ErrorState
          title={errorText(loadError)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setLoadError(null);
            setAttempt((a) => a + 1);
          }}
        />
      ) : !list ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : list.length === 0 ? (
        <Text tone="muted" className="py-4 text-center">
          <ShownText value={term('screens.gate.suggestions.empty')} />
        </Text>
      ) : (
        <View className="-mx-1 gap-3">
          {list.map((item) => {
            const key = keyOf(item);
            const action = (
              <>
                <Action item={item} busy={busy.has(key)} onPress={() => void tap(item)} />
                {errors[key] ? (
                  <Text tone="destructive" accessibilityRole="alert">
                    {errorText(errors[key])}
                  </Text>
                ) : null}
              </>
            );
            return item.kind === 'group' ? (
              <GroupSummary
                key={key}
                group={item.group}
                photoUri={item.group.photoMediaId ? photo(item.group.photoMediaId) : null}
              >
                {action}
              </GroupSummary>
            ) : (
              <Card key={key} className="gap-3">
                <View className="flex-row items-center gap-3">
                  <Avatar name={item.name} />
                  <View className="min-w-0 flex-1 gap-1">
                    <Text variant="title">{item.name}</Text>
                    <Text variant="caption" tone="muted">
                      <ShownText value={term('screens.gate.suggestions.page')} />
                    </Text>
                  </View>
                </View>
                {item.description ? <Text tone="muted">{item.description}</Text> : null}
                {action}
              </Card>
            );
          })}
        </View>
      )}
      {finishError ? (
        <Text tone="destructive" accessibilityRole="alert">
          {errorText(finishError)}
        </Text>
      ) : null}
      <Button
        testID="suggestions-finish"
        variant={skipping ? 'secondary' : 'primary'}
        label={term(
          skipping ? 'screens.gate.suggestions.skip' : 'screens.gate.suggestions.continue',
        )}
        disabled={finishing || busy.size > 0}
        onPress={() => void finish()}
      />
    </Placeholder>
  );
}
