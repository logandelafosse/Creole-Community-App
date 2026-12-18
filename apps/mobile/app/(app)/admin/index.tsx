import { InviteCodes, Moderators, PendingAccounts, SignupModeSetting } from '@kv/identity/native';
import { errorText, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { router } from 'expo-router';
import { useEffect } from 'react';

import { Placeholder } from '@/components/Placeholder';
import { loadMyProfile, myProfile, useMyProfile } from '@/profile/store';
import { getClient } from '@/session';

// The admin screen (K90, K91): sign-up mode, invite codes, accounts waiting
// for approval, moderators and admins, and the way to the action log. The
// layout lets only admins in.
export default function AdminScreen() {
  const client = getClient();
  const me = useMyProfile();
  useEffect(() => {
    if (client && !myProfile()) void loadMyProfile(client);
  }, [client]);
  return (
    <Placeholder title={term('screens.admin.title')}>
      {client ? (
        <>
          <SignupModeSetting client={client} />
          <InviteCodes client={client} />
          <PendingAccounts client={client} />
          <Moderators
            client={client}
            myActorId={me?.actorId ?? null}
            onLostAdmin={() => router.replace('/settings')}
          />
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
