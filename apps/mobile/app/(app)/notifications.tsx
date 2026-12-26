import { term } from '@kv/localization';
import type { NotificationTarget } from '@kv/notifications';
import { NotificationList } from '@kv/notifications/native';
import { ScreenTop } from '@kv/ui/native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useHiddenPeople } from '@/changes';
import { goBack } from '@/components/Placeholder';
import { useAskForPush } from '@/push';
import { getClient } from '@/session';

// Each notification opens its subject; that screen shows when it is gone.
function open(target: NotificationTarget) {
  if (target.kind === 'conversation') router.push(`/conversation/${target.id}`);
  else if (target.kind === 'post') router.push(`/post/${target.id}`);
  else if (target.kind === 'actor') router.push(`/actor/${target.id}`);
  else if (target.kind === 'claims') router.push('/moderation/claims');
  else if (target.kind === 'event') router.push(`/event/${target.id}`);
  else if (target.kind === 'rules') router.push('/community-rules');
  else if (target.kind === 'answered_group') router.push(`/group/${target.id}`);
  else router.push(`/group/manage/${target.id}`);
}

// My notifications (K72), from the bell in the app header. The first visit asks
// for push (K71), as Messages does.
export default function NotificationsScreen() {
  useAskForPush();
  const hidden = useHiddenPeople().all;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScreenTop
        title={term('screens.notifications.title')}
        onBack={goBack}
        backLabel={term('screens.back')}
        backTestID="screen-back"
      />
      <NotificationList client={getClient()} onOpen={open} hidden={hidden} />
    </SafeAreaView>
  );
}
