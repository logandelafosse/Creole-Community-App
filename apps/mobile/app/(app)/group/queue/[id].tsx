import { term } from '@kv/localization';
import { ReviewQueue } from '@kv/moderation/native';
import { router, useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// A group's reports (K89), from the group page's Review reports. The server
// lets only the group's organizers (and moderators) read them.
export default function GroupQueueScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.group.queueTitle')}>
      <ReviewQueue
        key={id}
        client={getClient()}
        scope={{ kind: 'group', id }}
        onOpenCase={(caseId) => router.push(`/group/case/${caseId}`)}
      />
    </Placeholder>
  );
}
