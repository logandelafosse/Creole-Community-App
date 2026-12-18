import { router } from 'expo-router';

import { NewGroupChat } from '@/messages/NewGroupChat';
import { getClient } from '@/session';

// Start a group chat (K68), from the Messages tab. Once made, its
// conversation opens in place of this screen.
export default function NewGroupChatScreen() {
  const back = () => (router.canGoBack() ? router.back() : router.replace('/messages'));
  return (
    <NewGroupChat
      client={getClient()}
      onCreated={(id) => router.replace(`/conversation/${id}`)}
      onCancel={back}
    />
  );
}
