import { router, useLocalSearchParams } from 'expo-router';

import { PostDetail } from '@/post/PostDetail';
import { getClient } from '@/session';

// One post with its comments (K54).
export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  return (
    <PostDetail
      key={id}
      client={getClient()}
      postId={id}
      onBack={back}
      onDeleted={back}
      onOpenAuthor={(actorId) => router.push(`/actor/${actorId}`)}
      onEditEvent={(eventId) => router.push(`/event/edit/${eventId}`)}
    />
  );
}
