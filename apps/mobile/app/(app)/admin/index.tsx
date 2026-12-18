import { InviteCodes, PendingAccounts, SignupModeSetting } from '@kv/identity/native';
import { errorText, term } from '@kv/localization';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// The admin screen (K90): sign-up mode, invite codes, and accounts waiting
// for approval. The layout lets only admins in.
export default function AdminScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.admin.title')}>
      {client ? (
        <>
          <SignupModeSetting client={client} />
          <InviteCodes client={client} />
          <PendingAccounts client={client} />
        </>
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
