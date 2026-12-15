import { TabsFromConfig } from '@/navigation/TabsFromConfig';
import { TAB_BAR } from '@/navigation/tabs';

// The tab bar comes from TAB_BAR (src/navigation/tabs.ts) only.
export default function TabsLayout() {
  return <TabsFromConfig tabs={TAB_BAR} />;
}
