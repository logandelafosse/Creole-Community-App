import { router, useLocalSearchParams } from 'expo-router';

import { EventPost } from '@/post/EventPost';
import { getClient } from '@/session';

// An event by its link (K83): its announcing post's screen, with the event on top.
export default function EventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  return (
    <EventPost
      key={id}
      client={getClient()}
      eventId={id}
      onBack={back}
      onOpenAuthor={(actorId) => router.push(`/actor/${actorId}`)}
      onEditEvent={(id) => router.push(`/event/edit/${id}`)}
    />
  );
}
