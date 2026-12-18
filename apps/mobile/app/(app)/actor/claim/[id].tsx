import { term } from '@kv/localization';
import { useLocalSearchParams } from 'expo-router';

import { ClaimPage } from '@/actor/ClaimPage';
import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// Claim a page (K81): proof for a moderator, then the claim's state.
export default function ClaimPageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.claim.title')}>
      <ClaimPage key={id} client={getClient()} pageId={id} />
    </Placeholder>
  );
}
