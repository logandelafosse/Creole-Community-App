import { router, useLocalSearchParams } from 'expo-router';

import { ChatScreen } from '@/messages/ChatScreen';
import { getClient } from '@/session';

// One conversation (K67).
export default function ConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/messages'));
  return <ChatScreen key={id} client={getClient()} conversationId={id} onBack={back} />;
}
