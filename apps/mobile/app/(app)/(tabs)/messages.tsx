import { term } from '@kv/localization';
import { ConversationList } from '@kv/messaging/native';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { useAvatarUrls } from '@/media/avatars';
import { useAskForPush } from '@/push';
import { getClient } from '@/session';

const useAvatars = (ids: readonly (string | null)[]) => useAvatarUrls(getClient(), ids);

// The Messages tab (K67): my conversations, latest first, and a way to start
// a group chat (K68). The first visit asks for push (K71), once ever on this phone.
export default function MessagesScreen() {
  useAskForPush();
  return (
    <Placeholder title={term('screens.messages.title')}>
      <Button
        variant="secondary"
        label={term('screens.messages.newGroupChat')}
        onPress={() => router.push('/group-chat/new')}
        className="self-start"
      />
      <ConversationList
        client={getClient()}
        onOpen={(id) => router.push(`/conversation/${id}`)}
        useAvatars={useAvatars}
      />
    </Placeholder>
  );
}
