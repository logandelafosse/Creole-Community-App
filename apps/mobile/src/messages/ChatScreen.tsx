// One conversation (K67): the thread from @kv/messaging, and the report sheet
// for a message (moderation is the app's to join with messaging). A group
// chat (K68) can be left from the header, and names its senders.
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Client } from '@kv/kernel';
import { t } from '@kv/localization';
import { useConversation } from '@kv/messaging';
import { ChatThread, LeaveConversationButton } from '@kv/messaging/native';
import { ReportSheet } from '@kv/moderation/native';
import { color } from '@kv/ui';
import { useState } from 'react';
import { Pressable, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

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
  const useNames = (ids: readonly string[]) => useSenderNames(client, ids);
  const scheme = useColorScheme();
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <View className="flex-row items-start justify-between gap-2 px-2.5 pt-2">
        <Pressable
          testID="chat-back"
          accessibilityRole="button"
          accessibilityLabel={t('screens.conversation.back')}
          onPress={onBack}
          className="min-h-11 min-w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
        >
          <Ionicons name="chevron-back" size={26} color={color('foreground', scheme)} />
        </Pressable>
        {group ? (
          <View className="flex-1 items-end">
            <LeaveConversationButton
              client={client}
              conversationId={conversationId}
              onLeft={onLeft}
            />
          </View>
        ) : null}
      </View>
      <ChatThread
        client={client}
        conversationId={conversationId}
        onReport={setReporting}
        useNames={useNames}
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
