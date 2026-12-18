import { term } from '@kv/localization';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { ClaimsQueue } from '@/moderation/ClaimsQueue';
import { getClient } from '@/session';

// Pending page claims for moderators (K81); the server refuses anyone else.
export default function ClaimsScreen() {
  return (
    <Placeholder title={term('screens.moderation.claims.title')}>
      <ClaimsQueue client={getClient()} onOpenPage={(id) => router.push(`/actor/${id}`)} />
    </Placeholder>
  );
}
