import { term } from '@kv/localization';
import { router, useLocalSearchParams } from 'expo-router';

import { ProfileView } from '@/actor/ProfileView';
import { Placeholder } from '@/components/Placeholder';
import { openFromCard } from '@/post/cardTap';
import { getClient } from '@/session';

// A member's or page's profile (K42), with a page's details and editing (K80),
// and Claim this page (K81).
export default function ProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.actor.title')}>
      <ProfileView
        key={id}
        client={getClient()}
        actorId={id}
        onFollowers={() => router.push(`/actor/followers/${id}`)}
        onFollowing={() => router.push(`/actor/following/${id}`)}
        onEdit={() => router.push('/edit-profile')}
        onOpenPost={openFromCard}
        onOpenGroup={(groupId) => router.push(`/group/${groupId}`)}
        onMessage={(conversationId) => router.push(`/conversation/${conversationId}`)}
        onEditPage={() => router.push(`/actor/edit/${id}`)}
        onPostAsPage={() => router.push(`/compose?as=${id}`)}
        onClaim={() => router.push(`/actor/claim/${id}`)}
      />
    </Placeholder>
  );
}
