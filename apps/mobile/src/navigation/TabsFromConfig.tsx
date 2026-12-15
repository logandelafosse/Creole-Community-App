import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, t, term, useUiLanguage } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { router, Tabs } from 'expo-router';
import { Pressable } from 'react-native';

import { SECTIONS, type TabItem } from './tabs';

/**
 * Renders the tab bar from a config array. Sections left out of `tabs` keep
 * their route but get no tab (href: null).
 */
export function TabsFromConfig({ tabs }: { tabs: TabItem[] }) {
  // Re-render the tab bar's names when the UI language changes.
  useUiLanguage();
  const shown = new Set(tabs.map((tab) => tab.name));
  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        headerTitle: () => null,
        headerShadowVisible: false,
        headerRight: ({ tintColor }) => (
          <SettingsButton color={tintColor ? String(tintColor) : undefined} />
        ),
      }}
    >
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: t(tab.title),
            tabBarLabel: ({ color }) => (
              <Term
                k={tab.title}
                style={{ color: String(color), fontSize: 10, textAlign: 'center' }}
              />
            ),
            tabBarAccessibilityLabel: shownLabel({ k: tab.title }),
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

/** Settings (and the language control in it) is one tap from every tab. */
function SettingsButton({ color }: { color?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={shownLabel(term('screens.settings.title'))}
      hitSlop={8}
      className="mr-4 min-h-11 min-w-11 items-center justify-center"
      onPress={() => router.push('/settings')}
    >
      <Ionicons name="settings-outline" size={24} color={color} />
    </Pressable>
  );
}
