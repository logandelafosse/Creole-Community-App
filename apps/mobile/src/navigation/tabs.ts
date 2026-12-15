import type Ionicons from '@expo/vector-icons/Ionicons';
import type { TKey } from '@kv/localization';
import type { ComponentProps } from 'react';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Every top-level section. Each has a route file in app/(app)/(tabs)/. */
export const SECTIONS = ['home', 'news', 'events', 'community', 'library', 'messages'] as const;
export type Section = (typeof SECTIONS)[number];

/** `title` is a catalog key; the tab bar shows its text in the UI language. */
export type TabItem = { name: Section; title: TKey; icon: IconName };

/** The product allows five tabs at most. */
export const MAX_TABS = 5;

/**
 * The tab bar, in order. Sections left out stay reachable by link but get no tab.
 * Decision K12 (default): Events opens from Home and Community.
 */
export const TAB_BAR: TabItem[] = [
  { name: 'home', title: 'tabs.home', icon: 'home-outline' },
  { name: 'news', title: 'tabs.news', icon: 'newspaper-outline' },
  { name: 'community', title: 'tabs.community', icon: 'people-outline' },
  { name: 'library', title: 'tabs.library', icon: 'library-outline' },
  { name: 'messages', title: 'tabs.messages', icon: 'chatbubbles-outline' },
];
