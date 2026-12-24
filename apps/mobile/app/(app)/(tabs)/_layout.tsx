import { useUnreadTotal } from '@kv/messaging';

import { PlaceholderBack } from '@/components/Placeholder';
import { TabsFromConfig } from '@/navigation/TabsFromConfig';
import { TAB_BAR } from '@/navigation/tabs';
import { useUnseen } from '@/navigation/useUnseen';
import { getClient } from '@/session';

// The tab bar comes from TAB_BAR (src/navigation/tabs.ts) only. Messages
// carries the unread total (K67).
export default function TabsLayout() {
  const unread = useUnreadTotal(getClient());
  const unseen = useUnseen(getClient());
  // Tab screens have the app header, not a Back button.
  return (
    <PlaceholderBack value={false}>
      <TabsFromConfig tabs={TAB_BAR} badges={{ messages: unread }} unseen={unseen} />
    </PlaceholderBack>
  );
}
