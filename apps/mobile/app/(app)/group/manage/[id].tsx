import { term } from '@kv/localization';
import { useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { ManageGroup } from '@/groups/ManageGroup';
import { getClient } from '@/session';

// Managing a group's members (K58), from the group page's Manage group.
export default function ManageGroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.groupManage.title')}>
      <ManageGroup key={id} client={getClient()} groupId={id} />
    </Placeholder>
  );
}
