import { useUnreadTotal } from '@kv/messaging';

import { TabsFromConfig } from '@/navigation/TabsFromConfig';
import { TAB_BAR } from '@/navigation/tabs';
import { getClient } from '@/session';

// The tab bar comes from TAB_BAR (src/navigation/tabs.ts) only. Messages
// carries the unread total (K67).
export default function TabsLayout() {
  const unread = useUnreadTotal(getClient());
  return <TabsFromConfig tabs={TAB_BAR} badges={{ messages: unread }} />;
}
