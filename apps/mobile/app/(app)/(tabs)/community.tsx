import { router } from 'expo-router';

import { GroupsBrowser } from '@/groups/GroupsBrowser';
import { getClient } from '@/session';

// The Community tab (K55): browse and search groups, and start one (K56). The
// directory comes later.
export default function CommunityScreen() {
  return (
    <GroupsBrowser
      client={getClient()}
      onOpenGroup={(id) => router.push(`/group/${id}`)}
      onEvents={() => router.push('/events')}
      onStartGroup={() => router.push('/group/new')}
    />
  );
}
