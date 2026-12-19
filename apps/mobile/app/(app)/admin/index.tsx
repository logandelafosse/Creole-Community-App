import { InviteCodes, Moderators, PendingAccounts, SignupModeSetting } from '@kv/identity/native';
import { errorText, term } from '@kv/localization';
import { Button, Text } from '@kv/ui/native';
import { router } from 'expo-router';
import { useEffect } from 'react';

import { Placeholder } from '@/components/Placeholder';
import { loadMyProfile, myProfile, useMyProfile } from '@/profile/store';
import { getClient } from '@/session';

// The admin screen (K90, K91, K92): sign-up mode, invite codes, accounts
// waiting for approval, moderators and admins, and the ways to the action
// log, the word filter and the community rules. The layout lets only admins in.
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
          <Button
            variant="secondary"
            label={term('screens.admin.wordFilter.open')}
            onPress={() => router.push('/admin/word-filter')}
          />
          <Button
            variant="secondary"
            label={term('screens.admin.rules.open')}
            onPress={() => router.push('/admin/rules')}
          />
        </>
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
