import { StaffOnly } from '@kv/identity/native';
import { term } from '@kv/localization';
import { EmptyState } from '@kv/ui/native';
import { Stack } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { GateWait } from '@/gate/GateViews';
import { getClient } from '@/session';

// The moderation routes open only for moderators and admins (K88). The
// server refuses anyone else as well.
export default function ModerationLayout() {
  return (
    <StaffOnly
      client={getClient()}
      loading={<GateWait />}
      fallback={
        <Placeholder title={term('screens.moderation.title')}>
          <EmptyState title={term('screens.moderation.notAllowed')} />
        </Placeholder>
      }
    >
      <Stack screenOptions={{ headerShown: false }} />
    </StaffOnly>
  );
}
