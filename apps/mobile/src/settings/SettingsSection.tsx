import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { View } from 'react-native';

/** One group of rows on Settings, under its heading. */
export function SettingsSection({
  title,
  level = 'heading',
  children,
}: {
  title: Shown;
  /** `title` for a group inside a section. */
  level?: 'heading' | 'title';
  children: ReactNode;
}) {
  return (
    <View className="gap-3">
      <Text variant={level} accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
        <ShownText value={title} />
      </Text>
      {children}
    </View>
  );
}
