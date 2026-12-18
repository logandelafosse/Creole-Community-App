import { term } from '@kv/localization';
import { ConversationList } from '@kv/messaging/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { useAvatarUrls } from '@/media/avatars';
import { getClient } from '@/session';

const useAvatars = (ids: readonly (string | null)[]) => useAvatarUrls(getClient(), ids);

// The Messages tab (K67): my conversations, latest first.
export default function MessagesScreen() {
  return (
    <Placeholder title={term('screens.messages.title')}>
      <ConversationList
        client={getClient()}
        onOpen={(id) => router.push(`/conversation/${id}`)}
        useAvatars={useAvatars}
      />
    </Placeholder>
  );
}
