// Start a group chat (K68): pick people I follow (members, not pages), up to
// the server's limit with me counted, name the chat, then one call:
// createGroupChat. The server checks each person again (a block, their
// message policy) and refuses with one code, so a block is never revealed.
import { listMyActors } from '@kv/actors';
import { listFollowing, type ListedActor } from '@kv/graph';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { errorText, t, term, type TermRef } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import {
  createGroupChat,
  getGroupChatMax,
  GROUP_MIN_OTHERS,
  GROUP_TITLE_MAX,
  sharedConversations,
} from '@kv/messaging';
import { Button, Chip, ErrorState, Input, Text } from '@kv/ui/native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Props = {
  client: Client | null;
  /** Made: the new chat's id. */
  onCreated: (conversationId: string) => void;
  onCancel: () => void;
};

/** The most people I follow that the picker offers (one server page). */
const FOLLOWING_PAGE = 100;

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; max: number; people: ListedActor[] };

/** The limit and the members I follow. */
async function load(client: Client): Promise<Result<{ max: number; people: ListedActor[] }>> {
  const [max, mine] = await Promise.all([getGroupChatMax(client), listMyActors(client)]);
  if (!max.ok) return max;
  if (!mine.ok) return mine;
  const me = mine.value.find((a) => a.kind === 'member');
  if (!me) return err('not_found');
  const following = await listFollowing(client, me.id, null, FOLLOWING_PAGE);
  if (!following.ok) return following;
  const people = following.value.items.filter((a) => a.kind === 'member');
  return ok({ max: max.value, people });
}

function Form({
  client,
  max,
  people,
  onCreated,
  onBusy,
}: {
  client: Client;
  max: number;
  people: ListedActor[];
  onCreated: (id: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [shown, setShown] = useState<{ title?: TermRef; people?: TermRef }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the call, so a second quick press makes no second chat.
  const creating = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const full = picked.length + 1 >= max;

  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : full ? p : [...p, id]));

  async function create() {
    if (creating.current) return;
    const clean = title.trim();
    const found = {
      title: !clean
        ? term('screens.groupChatNew.errors.titleEmpty')
        : [...clean].length > GROUP_TITLE_MAX
          ? term('screens.groupChatNew.errors.titleTooLong', { max: GROUP_TITLE_MAX })
          : undefined,
      people:
        picked.length < GROUP_MIN_OTHERS ? term('screens.groupChatNew.errors.tooFew') : undefined,
    };
    setShown(found);
    setFormError(null);
    if (found.title || found.people) return;
    creating.current = true;
    setBusy(true);
    onBusy(true);
    const res = await createGroupChat(client, picked, clean);
    // Gone (Cancel can't be pressed meanwhile, but back can): add and open nothing.
    if (!live.current) return;
    if (!res.ok) {
      creating.current = false;
      setBusy(false);
      onBusy(false);
      return setFormError(res.code);
    }
    // The server lists a group chat only after its first message; until then
    // the shared list holds it, so the chat opens with its title and Leave.
    sharedConversations(client).add({
      id: res.value,
      kind: 'group_chat',
      other: null,
      title: clean,
      closed: false,
      last: null,
      unreadCount: 0,
    });
    onCreated(res.value);
  }

  return (
    <>
      <Input
        label={term('screens.groupChatNew.name')}
        value={title}
        onChangeText={setTitle}
        editable={!busy}
        error={shown.title}
      />
      <View className="gap-2">
        <Text variant="title" accessibilityRole="header">
          <ShownText value={term('screens.groupChatNew.people')} />
        </Text>
        <Text variant="caption" tone="muted">
          {t('screens.groupChatNew.peopleNote', { max })}
        </Text>
        {people.length === 0 ? (
          <Text tone="muted">{t('screens.groupChatNew.noPeople')}</Text>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            {people.map((p) => {
              const on = picked.includes(p.id);
              return (
                <Chip
                  key={p.id}
                  label={p.name ?? term('graph.noName')}
                  selected={on}
                  disabled={busy || (full && !on)}
                  onPress={() => toggle(p.id)}
                />
              );
            })}
          </View>
        )}
        {shown.people ? (
          <Text tone="destructive">
            <ShownText value={shown.people} />
          </Text>
        ) : null}
      </View>
      {formError ? (
        <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {formError === 'not_accepting_messages'
            ? t('screens.groupChatNew.errors.notAccepting')
            : errorText(formError, { max })}
        </Text>
      ) : null}
      <Button
        label={term(busy ? 'screens.groupChatNew.creating' : 'screens.groupChatNew.create')}
        accessibilityLabel={t('screens.groupChatNew.create')}
        disabled={busy}
        onPress={() => void create()}
        className="w-full"
      />
    </>
  );
}

export function NewGroupChat({ client, onCreated, onCancel }: Props) {
  const [state, setState] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!client) return;
    let live = true;
    void load(client).then((res) => {
      if (live)
        setState(res.ok ? { kind: 'ready', ...res.value } : { kind: 'error', code: res.code });
    });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  let body: ReactNode;
  if (!client) body = <Text tone="muted">{errorText('unavailable')}</Text>;
  else if (state.kind === 'loading') {
    body = <ActivityIndicator accessibilityLabel={t('app.loading')} />;
  } else if (state.kind === 'error') {
    body = (
      <ErrorState
        title={errorText(state.code)}
        retryLabel={term('app.error.retry')}
        onRetry={() => {
          setState({ kind: 'loading' });
          setAttempt((a) => a + 1);
        }}
      />
    );
  } else {
    body = (
      <Form
        client={client}
        max={state.max}
        people={state.people}
        onCreated={onCreated}
        onBusy={setBusy}
      />
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScrollView
        contentContainerClassName="gap-5 p-4 pb-10"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View className="flex-row items-center gap-2">
          <Text variant="display" accessibilityRole="header" className="flex-1">
            <ShownText value={term('screens.groupChatNew.title')} />
          </Text>
          <Button
            variant="ghost"
            label={term('screens.groupChatNew.cancel')}
            disabled={busy}
            onPress={onCancel}
          />
        </View>
        {body}
      </ScrollView>
    </SafeAreaView>
  );
}
