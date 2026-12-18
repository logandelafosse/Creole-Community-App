import { AdminOnly } from '@kv/identity/native';
import { term } from '@kv/localization';
import { EmptyState } from '@kv/ui/native';
import { Stack } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { GateWait } from '@/gate/GateViews';
import { getClient } from '@/session';

// Every admin route opens only for an admin (K90). The admin reads and
// writes refuse anyone else on the server as well.
export default function AdminLayout() {
  return (
    <AdminOnly
      client={getClient()}
      loading={<GateWait />}
      fallback={
        <Placeholder title={term('screens.admin.title')}>
          <EmptyState title={term('screens.admin.notAllowed')} />
        </Placeholder>
      }
    >
      <Stack screenOptions={{ headerShown: false }} />
    </AdminOnly>
  );
}
