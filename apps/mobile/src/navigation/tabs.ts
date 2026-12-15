import type Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Every top-level section. Each has a route file in app/(tabs)/. */
export const SECTIONS = ['home', 'news', 'events', 'community', 'library', 'messages'] as const;
export type Section = (typeof SECTIONS)[number];

export type TabItem = { name: Section; title: string; icon: IconName };

/** The product allows five tabs at most. */
export const MAX_TABS = 5;

/**
 * The tab bar, in order. Sections left out stay reachable by link but get no tab.
 * Decision K12 (default): Events opens from Home and Community.
 * English titles until the localization catalogs land.
 */
export const TAB_BAR: TabItem[] = [
  { name: 'home', title: 'Home', icon: 'home-outline' },
  { name: 'news', title: 'News', icon: 'newspaper-outline' },
  { name: 'community', title: 'Community', icon: 'people-outline' },
  { name: 'library', title: 'Library', icon: 'library-outline' },
  { name: 'messages', title: 'Messages', icon: 'chatbubbles-outline' },
];
