import { term } from '@kv/localization';
import { ReviewQueue } from '@kv/moderation/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// The moderation queue (K88). The server lets only moderators and admins read
// it; anyone else sees that they're not allowed.
export default function ModerationQueueScreen() {
  return (
    <Placeholder title={term('screens.moderation.queue.title')}>
      <ReviewQueue
        client={getClient()}
        onOpenCase={(id) => router.push(`/moderation/case/${id}`)}
      />
    </Placeholder>
  );
}
