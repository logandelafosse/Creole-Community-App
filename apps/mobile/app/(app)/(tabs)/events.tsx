import { EventList } from '@kv/events/native';
import { router } from 'expo-router';
import { View } from 'react-native';

import { getClient } from '@/session';

// Events (K83): upcoming events. An event opens its announcing post's screen,
// which shows the event above the post's reactions and comments.
export default function EventsScreen() {
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <EventList client={getClient()} onOpenEvent={(e) => router.push(`/post/${e.postId}`)} />
    </View>
  );
}
