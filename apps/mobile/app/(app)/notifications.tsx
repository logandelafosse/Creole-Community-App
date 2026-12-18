import { shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import type { NotificationTarget } from '@kv/notifications';
import { NotificationList } from '@kv/notifications/native';
import { Text } from '@kv/ui/native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAskForPush } from '@/push';
import { getClient } from '@/session';

const TITLE = term('screens.notifications.title');

// Each notification opens its subject; that screen shows when it is gone.
function open(target: NotificationTarget) {
  if (target.kind === 'conversation') router.push(`/conversation/${target.id}`);
  else if (target.kind === 'post') router.push(`/post/${target.id}`);
  else if (target.kind === 'actor') router.push(`/actor/${target.id}`);
  else if (target.kind === 'claims') router.push('/moderation/claims');
  else if (target.kind === 'event') router.push(`/event/${target.id}`);
  else router.push(`/group/manage/${target.id}`);
}

// My notifications (K72). The first visit asks for push (K71), as Messages does.
export default function NotificationsScreen() {
  useAskForPush();
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <NotificationList
        client={getClient()}
        onOpen={open}
        header={
          <Text
            variant="display"
            className="mb-4"
            accessibilityRole="header"
            accessibilityLabel={shownLabel(TITLE)}
          >
            <ShownText value={TITLE} />
          </Text>
        }
      />
    </SafeAreaView>
  );
}
