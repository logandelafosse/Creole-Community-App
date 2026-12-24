import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, t, useUiLanguage } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { color, fonts, softShadowUp } from '@kv/ui';
import { useColorScheme } from '@kv/ui/native';
import { Tabs } from 'expo-router';
import { useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppHeader } from './AppHeader';
import { SECTIONS, type Section, type TabItem } from './tabs';

// React Navigation's tab bar is 49 points plus the safe area, whatever the
// text size, and its one-line name under the icon takes about 17 of them (13
// points). The names follow the text size, so at scale s a name that wraps
// to two lines needs 2 * 17 * s, which is 17 * (2s - 1) more than the one
// line the bar holds at the normal size (51 more at s = 2). The bar grows by
// that above the normal size. Device checks confirm it (docs/testing.md,
// Accessibility checklist).
const BAR = 49;
const LABEL_LINE = 17;

/** The room that names on two lines need above the usual height, at this text size. */
const growth = (fontScale: number) =>
  fontScale > 1 ? Math.ceil(LABEL_LINE * (2 * fontScale - 1)) : 0;

/** The bar's height with the safe area, for what sits above it on any screen. */
export function useTabBarHeight(): number {
  const { fontScale } = useWindowDimensions();
  return BAR + useSafeAreaInsets().bottom + growth(fontScale);
}

type Props = {
  tabs: TabItem[];
  /** A count shown on a tab, such as unread messages; none at zero. */
  badges?: Partial<Record<Section, number>>;
  /** Whether the header's bell shows its dot. */
  unseen?: boolean;
};

/**
 * Renders the tab bar from a config array. Sections left out of `tabs` keep
 * their route but get no tab (href: null). Styled as in docs/design/README.md:
 * a white bar with rounded top corners and a gold pill behind the current tab.
 */
export function TabsFromConfig({ tabs, badges = {}, unseen = false }: Props) {
  // Re-render the tab bar's names when the UI language changes.
  useUiLanguage();
  const scheme = useColorScheme();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const grow = growth(fontScale);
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
          ...softShadowUp,
          ...(grow > 0 ? { height: BAR + insets.bottom + grow } : {}),
        },
        header: () => <AppHeader unseen={unseen} />,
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
                  testID={`tab-pill-${tab.name}`}
                  // The gold fill is under 3:1 on the white bar, so the current tab also gets
                  // an edge (#165). Other tabs keep a clear one, so nothing shifts.
                  className={
                    'h-8 w-[54px] items-center justify-center rounded-full border ' +
                    (focused
                      ? 'border-foreground bg-accent dark:border-accent-dark dark:bg-accent-dark'
                      : 'border-transparent')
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
