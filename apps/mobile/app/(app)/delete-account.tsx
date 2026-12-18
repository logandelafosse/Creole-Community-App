import { DeleteAccount } from '@kv/identity/native';
import { ok } from '@kv/kernel';
import { term } from '@kv/localization';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { appGate } from '@/gate/appGate';
import { getClient } from '@/session';
import { signOutOfApp } from '@/signOut';

// Delete account (K96): asks for the deletion, then signs out on every phone.
export default function DeleteAccountScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.deleteAccount.title')}>
      <DeleteAccount
        client={client}
        onSignOut={async () => (client ? signOutOfApp(client, 'global') : ok(null))}
        onPending={() => void appGate.refresh()}
        onKeep={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
      />
    </Placeholder>
  );
}
