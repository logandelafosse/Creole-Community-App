import { InviteCodes, Moderators, PendingAccounts, SignupModeSetting } from '@kv/identity/native';
import { errorText, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// The admin screen (K90, K91): sign-up mode, invite codes, accounts waiting
// for approval, moderators and admins, and the way to the action log. The
// layout lets only admins in.
export default function AdminScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.admin.title')}>
      {client ? (
        <>
          <SignupModeSetting client={client} />
          <InviteCodes client={client} />
          <PendingAccounts client={client} />
          <Moderators client={client} />
          <Button
            variant="secondary"
            label={term('screens.admin.staff.openLog')}
            onPress={() => router.push('/admin/log')}
          />
        </>
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
