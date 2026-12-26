import { router } from 'expo-router';

import { groupsChanged } from '@/groups/changed';
import { NewGroup } from '@/groups/NewGroup';
import { getClient } from '@/session';

// Start a group (K56), from the Community tab. Once made, its page opens in
// place of this screen (not after Cancel), and the groups lists read again.
export default function NewGroupScreen() {
  return (
    <NewGroup
      client={getClient()}
      onCreated={(id, open) => {
        groupsChanged();
        if (open) router.replace(`/group/${id}`);
      }}
      onUnsure={groupsChanged}
      onCancel={() => (router.canGoBack() ? router.back() : router.replace('/community'))}
    />
  );
}
