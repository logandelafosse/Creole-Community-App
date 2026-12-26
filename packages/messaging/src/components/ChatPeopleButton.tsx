import { useRequestGate, type Client, type Result } from '@kv/kernel';
import { errorText, t, term } from '@kv/localization';
import { Avatar, Button, ErrorState, ListRow, Sheet } from '@kv/ui/native';
import { useState } from 'react';
import { ActivityIndicator, Keyboard } from 'react-native';

import { listChatPeople, type ChatPerson } from '../index';

export type ChatPeopleButtonProps = {
  /** Null in a build with no backend. */
  client: Client | null;
  conversationId: string;
  /** Open a person's profile. */
  onOpen: (actorId: string) => void;
  /** Looks up these photos, as in ConversationList: the app supplies it. */
  useAvatars?: (ids: readonly (string | null)[]) => (mediaId: string) => string | null;
};

const noPhotos = () => () => null;

/** Shows who is in a group chat, in a sheet, read each time it opens. */
export function ChatPeopleButton({
  client,
  conversationId,
  onOpen,
  useAvatars = noPhotos,
}: ChatPeopleButtonProps) {
  const gate = useRequestGate(client);
  const [open, setOpen] = useState(false);
  // Null while the list is being read.
  const [people, setPeople] = useState<Result<ChatPerson[]> | null>(null);
  const photo = useAvatars(people?.ok ? people.value.map((p) => p.avatarMediaId) : []);

  const read = () => {
    if (!client) return;
    setPeople(null);
    void gate.latest('people', () => listChatPeople(client, conversationId), setPeople);
  };
  const show = () => {
    // A keyboard left up from a message would cover the sheet.
    Keyboard.dismiss();
    setOpen(true);
    read();
  };

  return (
    <>
      <Button
        testID="chat-people"
        variant="ghost"
        label={term('messaging.people.show')}
        disabled={!client}
        onPress={show}
        className="mx-2 self-start px-3"
      />
      <Sheet open={open} onOpenChange={setOpen} title={term('messaging.people.title')} scrolls>
        {!people ? (
          <ActivityIndicator accessibilityLabel={t('app.loading')} />
        ) : people.ok ? (
          people.value.map((p) => {
            const name = p.name ?? t('messaging.noName');
            return (
              <ListRow
                key={p.id}
                testID={`chat-person-${p.id}`}
                title={name}
                subtitle={p.me ? term('messaging.thread.you') : undefined}
                leading={
                  <Avatar
                    name={name}
                    uri={(p.avatarMediaId && photo(p.avatarMediaId)) || undefined}
                    size="sm"
                  />
                }
                // My own row and a hidden profile have nowhere to go.
                onPress={
                  p.me || p.name === null
                    ? undefined
                    : () => {
                        setOpen(false);
                        onOpen(p.id);
                      }
                }
              />
            );
          })
        ) : (
          <ErrorState
            inline
            title={errorText(people.code)}
            retryLabel={term('app.error.retry')}
            onRetry={read}
          />
        )}
        <Button
          variant="secondary"
          label={term('messaging.people.close')}
          onPress={() => setOpen(false)}
        />
      </Sheet>
    </>
  );
}
