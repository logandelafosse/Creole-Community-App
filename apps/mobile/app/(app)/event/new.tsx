import { router } from 'expo-router';

import { setPostedNotice, setUnsureNotice } from '@/compose/posted';
import { NewEvent } from '@/events/NewEvent';
import { getClient } from '@/session';

// Create an event (K84), from the Events tab. Once made, its announcing post
// is the post just sent: the Events list and Home read again. The event's post
// opens in place of this screen (a held one first says why it waits).
export default function NewEventScreen() {
  return (
    <NewEvent
      client={getClient()}
      onCreated={(e) => setPostedNotice({ id: e.postId, state: e.state, reason: e.reason })}
      onOpen={(postId) => router.replace(`/post/${postId}`)}
      onUnsure={setUnsureNotice}
      onCancel={() => (router.canGoBack() ? router.back() : router.replace('/events'))}
    />
  );
}
