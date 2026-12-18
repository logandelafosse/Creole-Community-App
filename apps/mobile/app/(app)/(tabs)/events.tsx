import { EventList } from '@kv/events/native';
import { router } from 'expo-router';
import { View } from 'react-native';

import { usePostedNotice } from '@/compose/posted';
import { getClient } from '@/session';

// Events (K83): upcoming events. An event opens its announcing post's screen,
// which shows the event above the post's reactions and comments. Create an
// event (K84) opens the form; the list reads again once a post (an event's
// announcing post among them) has just been made.
export default function EventsScreen() {
  const version = usePostedNotice()?.id;
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <EventList
        client={getClient()}
        version={version}
        onOpenEvent={(e) => router.push(`/post/${e.postId}`)}
        onCreate={() => router.push('/event/new')}
      />
    </View>
  );
}
