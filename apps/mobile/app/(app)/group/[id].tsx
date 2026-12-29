import { term } from '@kv/localization';
import { router, useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { GroupPage } from '@/groups/GroupPage';
import { openFromCard } from '@/post/cardTap';
import { getClient } from '@/session';

// A group's page (K55).
export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.group.title')}>
      <GroupPage
        key={id}
        client={getClient()}
        groupId={id}
        onOpenPost={openFromCard}
        onOpenAuthor={(actorId) => router.push(`/actor/${actorId}`)}
        onCompose={(groupId) => router.push({ pathname: '/compose', params: { group: groupId } })}
        onManage={(groupId) => router.push(`/group/manage/${groupId}`)}
        onReports={(groupId) => router.push(`/group/queue/${groupId}`)}
      />
    </Placeholder>
  );
}
