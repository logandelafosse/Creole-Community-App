import { term } from '@kv/localization';
import { router, useLocalSearchParams } from 'expo-router';

import { FollowsView } from '@/actor/FollowsView';
import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// Everyone in one profile's followers list (K42).
export default function FollowersScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.actor.followersTitle')}>
      <FollowsView
        key={id}
        client={getClient()}
        actorId={id}
        list="followers"
        onOpen={(actor) => router.push(`/actor/${actor}`)}
      />
    </Placeholder>
  );
}
