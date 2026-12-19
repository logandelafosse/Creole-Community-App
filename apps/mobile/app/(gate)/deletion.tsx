import { DeletionPending } from '@kv/identity/native';
import { term } from '@kv/localization';

import { Placeholder } from '@/components/Placeholder';
import { appGate } from '@/gate/appGate';
import { getClient } from '@/session';
import { signOutOfApp } from '@/signOut';

// An account whose deletion is pending (K96): cancel it, or sign out.
export default function DeletionScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.gate.deletion.title')}>
      {client ? (
        <DeletionPending
          client={client}
          onCancelled={() => void appGate.refresh()}
          onSignOut={() => signOutOfApp(client)}
        />
      ) : null}
    </Placeholder>
  );
}
