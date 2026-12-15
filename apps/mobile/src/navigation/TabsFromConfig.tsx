import Ionicons from '@expo/vector-icons/Ionicons';
import { t } from '@kv/localization';
import { Tabs } from 'expo-router';

import { SECTIONS, type TabItem } from './tabs';

/**
 * Renders the tab bar from a config array. Sections left out of `tabs` keep
 * their route but get no tab (href: null).
 */
export function TabsFromConfig({ tabs }: { tabs: TabItem[] }) {
  const shown = new Set(tabs.map((t) => t.name));
  return (
    <Tabs screenOptions={{ headerShown: false }}>
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: t(tab.title),
            tabBarAccessibilityLabel: t(tab.title),
            tabBarIcon: ({ color, size }) => (
              <Ionicons name={tab.icon} color={String(color)} size={size} />
            ),
          }}
        />
      ))}
      {SECTIONS.filter((name) => !shown.has(name)).map((name) => (
        <Tabs.Screen key={name} name={name} options={{ href: null }} />
      ))}
    </Tabs>
  );
}
