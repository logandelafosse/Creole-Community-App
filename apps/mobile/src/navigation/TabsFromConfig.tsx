import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, t, useUiLanguage } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color, fonts } from '@kv/ui';
import { Tabs } from 'expo-router';
import { useColorScheme, View } from 'react-native';

import { AppHeader } from './AppHeader';
import { SECTIONS, type Section, type TabItem } from './tabs';

type Props = {
  tabs: TabItem[];
  /** A count shown on a tab, such as unread messages; none at zero. */
  badges?: Partial<Record<Section, number>>;
};

/**
 * Renders the tab bar from a config array. Sections left out of `tabs` keep
 * their route but get no tab (href: null). Styled as in docs/design/README.md:
 * a white bar with rounded top corners and a gold pill behind the current tab.
 */
export function TabsFromConfig({ tabs, badges = {} }: Props) {
  // Re-render the tab bar's names when the UI language changes.
  useUiLanguage();
  const scheme = useColorScheme();
  const shown = new Set(tabs.map((tab) => tab.name));
  return (
    <Tabs
      screenOptions={{
        sceneStyle: { backgroundColor: color('background', scheme) },
        tabBarActiveTintColor: color('foreground', scheme),
        tabBarInactiveTintColor: color('muted-foreground', scheme),
        tabBarStyle: {
          backgroundColor: color('card', scheme),
          borderTopWidth: 0,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          paddingTop: 8,
          boxShadow: '0px -4px 18px rgba(74, 54, 20, 0.10)',
        },
        header: () => <AppHeader />,
      }}
    >
      {tabs.map((tab) => {
        const count = badges[tab.name] ?? 0;
        const name = shownLabel({ k: tab.title });
        return (
          <Tabs.Screen
            key={tab.name}
            name={tab.name}
            options={{
              title: t(tab.title),
              tabBarBadge: count > 0 ? (count > 99 ? '99+' : count) : undefined,
              tabBarBadgeStyle: {
                backgroundColor: color('primary', scheme),
                color: color('primary-foreground', scheme),
                fontFamily: fonts.bodyBold,
              },
              tabBarLabel: ({ color: tint }) => (
                <Term
                  k={tab.title}
                  style={{
                    color: String(tint),
                    fontFamily: fonts.bodyBold,
                    fontSize: 13,
                    textAlign: 'center',
                  }}
                />
              ),
              tabBarAccessibilityLabel:
                count > 0 ? `${name}, ${t('messaging.list.unread', { count })}` : name,
              // Device tests tap the tab by id: the label sits low enough that a tap
              // on its text can land in the system bar under the tab bar.
              tabBarButtonTestID: `tab-${tab.name}`,
              tabBarIcon: ({ color: tint, focused }) => (
                <View
                  className={
                    'h-8 w-[54px] items-center justify-center rounded-full ' +
                    (focused ? 'bg-accent dark:bg-accent-dark' : '')
                  }
                >
                  <Ionicons
                    name={tab.icon}
                    // The gold pill keeps ink in both schemes.
                    color={focused ? color('accent-foreground', scheme) : String(tint)}
                    size={25}
                  />
                </View>
              ),
            }}
          />
        );
      })}
      {SECTIONS.filter((name) => !shown.has(name)).map((name) => (
        <Tabs.Screen key={name} name={name} options={{ href: null }} />
      ))}
    </Tabs>
  );
}
