import type { Client } from '@kv/kernel';
import { useSendKey } from '@kv/kernel/native';
import { errorText, t, term } from '@kv/localization';
import { Button, EmptyState, ErrorState, Input, Text } from '@kv/ui/native';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, View } from 'react-native';

import {
  GAP,
  insertMessages,
  listMessages,
  markRead,
  MAX_MESSAGE,
  send,
  SEND_STOPS,
  sharedConversations,
  useConversation,
  watchConversation,
  type ConversationWatch,
  type Message,
} from '../index';
import { MessageBubble } from './MessageBubble';

export type ChatThreadProps = {
  /** Null in a build with no backend. */
  client: Client | null;
  conversationId: string;
  /** Report someone else's message; the app shows the report sheet. */
  onReport: (messageId: string) => void;
  /**
   * A hook that looks up the names of a group chat's senders and gives each
   * one's name once known (null for a hidden profile). The app supplies it
   * (messaging doesn't read profiles).
   */
  useNames?: (actorIds: readonly string[]) => (actorId: string) => string | null;
  /** Whom I just blocked: a group chat leaves their messages out at once, as the server does. */
  blocked?: ReadonlySet<string>;
  /** The screen's top, given the conversation's name; without it the name is a large title. */
  top?: (title: string) => ReactNode;
};

const noNames = () => () => null;
const NOBODY: ReadonlySet<string> = new Set();

/** One conversation: its messages, kept live, and a composer. */
export function ChatThread({ client, ...rest }: ChatThreadProps) {
  if (!client) return <Text tone="muted">{errorText('unavailable')}</Text>;
  return <Thread client={client} {...rest} />;
}

type Load = { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready' };

function Thread({
  client,
  conversationId: id,
  onReport,
  useNames = noNames,
  blocked = NOBODY,
  top,
}: ChatThreadProps & { client: Client }) {
  const listed = useConversation(client, id);
  // Leaving takes the chat out of the list at once: keep what was known meanwhile.
  const [known, setKnown] = useState(listed);
  if (listed && listed !== known) setKnown(listed);
  const convo = listed ?? known;
  const group = convo?.kind === 'group_chat';
  const name = convo?.other?.name ?? t('messaging.noName');
  // Until the list has this conversation (a new one), the header says what it is.
  const title = convo ? (convo.title ?? name) : t('screens.conversation.title');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  // Newest first, as the list shows them from the bottom up.
  const [loaded, setMessages] = useState<Message[]>([]);
  const messages = group ? loaded.filter((m) => !blocked.has(m.senderId)) : loaded;
  const [cursor, setCursor] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [moreError, setMoreError] = useState<string | null>(null);
  const watch = useRef<ConversationWatch | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  // Set at once, so a second tap before the re-render can't send twice.
  const inFlight = useRef(false);
  const sendKey = useSendKey();
  const [sendError, setSendError] = useState<string | null>(null);
  // Keeping the thread live failed (say, a network error): offer a reload.
  const [liveError, setLiveError] = useState<string | null>(null);
  // A refusal that holds whatever is typed: the composer stays disabled.
  const [refused, setRefused] = useState<string | null>(null);
  const stopped = refused ?? (convo?.closed ? 'conversation_closed' : null);
  const senders = [...new Set(messages.filter((m) => !m.mine).map((m) => m.senderId))];
  const senderName = useNames(group ? senders : []);
  const author = (m: Message) =>
    m.mine
      ? t('messaging.thread.you')
      : group
        ? (senderName(m.senderId) ?? t('messaging.noName'))
        : name;

  // Mark read up to the newest message I now have, and clear its unread count.
  const seen = useCallback(
    async (newest: Message | undefined) => {
      if (!newest) return;
      const res = await markRead(client, id, newest.id);
      if (!res.ok) return;
      const store = sharedConversations(client);
      store.markSeen(id);
      // A list read that raced the mark could bring the old count back.
      void store.refresh();
    },
    [client, id],
  );

  useEffect(() => {
    let live = true;
    void listMessages(client, id).then((res) => {
      if (!live) return;
      if (!res.ok) return setLoad({ kind: 'error', code: res.code });
      setMessages(res.value.items);
      setCursor(res.value.cursor);
      setLoad({ kind: 'ready' });
      setLiveError(null);
      void seen(res.value.items[0]);
      watch.current = watchConversation(
        client,
        id,
        res.value.items,
        (fresh) => {
          setMessages((shown) => insertMessages(shown, fresh));
          void seen(fresh[fresh.length - 1]);
        },
        (code) => {
          // Too much was missed to catch up: read the conversation again.
          if (code === GAP) setAttempt((n) => n + 1);
          else setLiveError(code);
        },
      );
    });
    return () => {
      live = false;
      watch.current?.stop();
      watch.current = null;
    };
  }, [client, id, attempt, seen]);

  const earlier = async () => {
    if (!cursor) return;
    setMoreError(null);
    const res = await listMessages(client, id, cursor);
    if (!res.ok) return setMoreError(res.code);
    setMessages((shown) => insertMessages(shown, res.value.items));
    setCursor(res.value.cursor);
  };

  // A message typed again is a new one, even with the same words: "ok" can be said twice.
  const type = (text: string) => {
    sendKey.renew();
    setDraft(text);
  };

  const ready = load.kind === 'ready';

  const submit = async () => {
    if (inFlight.current || !ready || stopped || !draft.trim()) return;
    inFlight.current = true;
    const text = draft;
    setSending(true);
    setSendError(null);
    const res = await sendKey.send([id, text], (key) => send(client, id, text, key));
    inFlight.current = false;
    setSending(false);
    if (!res.ok) {
      // The typed text stays, so nothing is lost.
      if (SEND_STOPS.includes(res.code)) setRefused(res.code);
      else setSendError(res.code);
      return;
    }
    // Keep anything typed while it was sending.
    setDraft((d) => (d === text ? '' : d));
    await watch.current?.refresh();
  };

  return (
    // Padding on both phones: Android draws edge to edge, so the window doesn't
    // shrink for the keyboard.
    <KeyboardAvoidingView testID="chat-keyboard" className="flex-1" behavior="padding">
      {top ? (
        top(title)
      ) : (
        <Text variant="display" accessibilityRole="header" className="px-6 pt-6">
          {title}
        </Text>
      )}
      {load.kind === 'loading' ? (
        <ActivityIndicator accessibilityLabel={t('app.loading')} />
      ) : load.kind === 'error' ? (
        <ErrorState
          title={errorText(load.code)}
          retryLabel={term('app.error.retry')}
          onRetry={() => {
            setLoad({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}
        />
      ) : messages.length === 0 && !cursor ? (
        // Outside the list: an inverted list would show it upside down.
        <View className="flex-1 px-6">
          <EmptyState title={term('messaging.thread.empty')} />
        </View>
      ) : (
        <FlatList
          inverted
          className="flex-1"
          contentContainerClassName="gap-2 px-6 py-4"
          data={messages}
          keyExtractor={(m) => m.id}
          renderItem={({ item, index }) => (
            <MessageBubble
              message={item}
              author={author(item)}
              // In a group chat, name the sender above each run of their messages.
              showAuthor={group && !item.mine && messages[index + 1]?.senderId !== item.senderId}
              onReport={item.mine ? undefined : () => onReport(item.id)}
            />
          )}
          ListFooterComponent={
            cursor ? (
              <View className="gap-1">
                {moreError ? (
                  <Text tone="destructive" accessibilityRole="alert">
                    {errorText(moreError)}
                  </Text>
                ) : null}
                <Button
                  testID="chat-earlier"
                  variant="ghost"
                  label={term('messaging.thread.earlier')}
                  onPress={() => void earlier()}
                />
              </View>
            ) : undefined
          }
        />
      )}
      <View className="gap-2 px-6 pb-4">
        {liveError && ready ? (
          <View className="gap-1">
            <Text tone="destructive" accessibilityRole="alert">
              {errorText(liveError)}
            </Text>
            <Button
              testID="chat-reload"
              variant="ghost"
              label={term('app.error.retry')}
              onPress={() => setAttempt((n) => n + 1)}
            />
          </View>
        ) : null}
        {stopped ? (
          <Text tone="muted" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {errorText(stopped)}
          </Text>
        ) : null}
        <Input
          testID="chat-composer"
          label={term('messaging.thread.composer')}
          value={draft}
          onChangeText={type}
          editable={ready && !stopped}
          maxLength={MAX_MESSAGE}
          multiline
          // A long message scrolls in its box, so Send stays above the keyboard.
          className="max-h-36"
          error={sendError ? errorText(sendError) : undefined}
        />
        <Button
          testID="chat-send"
          label={term('messaging.thread.send')}
          disabled={!ready || !!stopped || sending || !draft.trim()}
          onPress={() => void submit()}
        />
      </View>
    </KeyboardAvoidingView>
  );
}
