// Who a comment goes out as: the member, or a page they manage. Only shown
// when there is a choice. The composer (K53) has its own Post as control;
// the two should become one shared control once both are in.
import { listMyActors, type MyActor } from '@kv/actors';
import type { Client } from '@kv/kernel';
import { t, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Chip, Text } from '@kv/ui/native';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

export type ActingAs = {
  /** Who the caller can act as, member first; null until read. */
  actors: MyActor[] | null;
  chosen: MyActor | null;
  choose: (id: string) => void;
  error: string | null;
  retry: () => void;
};

export function useActingAs(client: Client): ActingAs {
  const [actors, setActors] = useState<MyActor[] | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void listMyActors(client).then((res) => {
      if (!live) return;
      if (res.ok) setActors(res.value);
      else setError(res.code);
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((a) => a + 1);
  }, []);

  const chosen = actors?.find((a) => a.id === chosenId) ?? actors?.[0] ?? null;
  return { actors, chosen, choose: setChosenId, error, retry };
}

/** Chips to pick who comments, when the caller manages a page. */
export function ActingAsChips({ actingAs }: { actingAs: ActingAs }) {
  const { actors, chosen, choose } = actingAs;
  if (!actors || actors.length < 2) return null;
  return (
    <View className="flex-row flex-wrap items-center gap-2">
      <Text variant="caption" tone="muted">
        <ShownText value={term('screens.post.commentAs')} />
      </Text>
      <View
        className="flex-row flex-wrap gap-2"
        accessibilityRole="radiogroup"
        accessibilityLabel={t('screens.post.commentAs')}
      >
        {actors.map((a) => (
          <Chip
            key={a.id}
            testID={`comment-as-${a.id}`}
            role="radio"
            label={a.name ?? term('profile.noName')}
            selected={chosen?.id === a.id}
            onPress={() => choose(a.id)}
          />
        ))}
      </View>
    </View>
  );
}
