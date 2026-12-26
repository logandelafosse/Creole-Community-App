// One conversation (K67): the thread from @kv/messaging, and the report sheet
// for a message (moderation is the app's to join with messaging). A group
// chat (K68) can be left from the header, and names its senders.
import type { Client } from '@kv/kernel';
import { term } from '@kv/localization';
import { useConversation } from '@kv/messaging';
import { ChatThread, LeaveConversationButton } from '@kv/messaging/native';
import { ReportSheet } from '@kv/moderation/native';
import { ScreenTop } from '@kv/ui/native';
import { useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useHiddenPeople } from '@/changes';

import { useSenderNames } from './senderNames';

type Props = {
  client: Client | null;
  conversationId: string;
  onBack: () => void;
  /** Left the group chat. */
  onLeft: () => void;
};

export function ChatScreen({ client, conversationId, onBack, onLeft }: Props) {
  const [reporting, setReporting] = useState<string | null>(null);
  const convo = useConversation(client, conversationId);
  // Leaving takes the chat out of the list at once; the button stays meanwhile.
  const [group, setGroup] = useState(false);
  if (convo?.kind === 'group_chat' && !group) setGroup(true);
  const { blocked } = useHiddenPeople();
  const useNames = (ids: readonly string[]) => useSenderNames(client, ids);
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ChatThread
        client={client}
        conversationId={conversationId}
        onReport={setReporting}
        useNames={useNames}
        blocked={blocked}
        top={(title) => (
          <ScreenTop
            title={title}
            onBack={onBack}
            backLabel={term('screens.conversation.back')}
            backTestID="chat-back"
            end={
              group ? (
                <LeaveConversationButton
                  client={client}
                  conversationId={conversationId}
                  onLeft={onLeft}
                />
              ) : null
            }
          />
        )}
      />
      {client && reporting ? (
        <ReportSheet
          open
          onOpenChange={(open) => (open ? undefined : setReporting(null))}
          client={client}
          subjectType="message"
          subjectId={reporting}
        />
      ) : null}
    </SafeAreaView>
  );
}
