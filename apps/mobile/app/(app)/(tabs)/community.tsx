import { router } from 'expo-router';

import { GroupsBrowser } from '@/groups/GroupsBrowser';
import { getClient } from '@/session';

// The Community tab (K55): browse and search groups, start one (K56), and open
// the directory of organizations (K80) or Find people.
export default function CommunityScreen() {
  return (
    <GroupsBrowser
      client={getClient()}
      onOpenGroup={(id) => router.push(`/group/${id}`)}
      onEvents={() => router.push('/events')}
      onDirectory={() => router.push('/directory')}
      onPeople={() => router.push('/people')}
      onStartGroup={() => router.push('/group/new')}
    />
  );
}
