// One conversation (K67): the thread from @kv/messaging, and the report sheet
// for a message (moderation is the app's to join with messaging).
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Client } from '@kv/kernel';
import { t } from '@kv/localization';
import { ChatThread } from '@kv/messaging/native';
import { ReportSheet } from '@kv/moderation/native';
import { color } from '@kv/ui';
import { useState } from 'react';
import { Pressable, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Props = { client: Client | null; conversationId: string; onBack: () => void };

export function ChatScreen({ client, conversationId, onBack }: Props) {
  const [reporting, setReporting] = useState<string | null>(null);
  const scheme = useColorScheme();
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <View className="flex-row px-2.5 pt-2">
        <Pressable
          testID="chat-back"
          accessibilityRole="button"
          accessibilityLabel={t('screens.conversation.back')}
          onPress={onBack}
          className="min-h-11 min-w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
        >
          <Ionicons name="chevron-back" size={26} color={color('foreground', scheme)} />
        </Pressable>
      </View>
      <ChatThread client={client} conversationId={conversationId} onReport={setReporting} />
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
