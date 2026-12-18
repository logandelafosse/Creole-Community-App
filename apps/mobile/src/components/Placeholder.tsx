import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';
import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * The generic screen container: safe area, scrolling, and the screen's title as
 * its header, with the screen's content below.
 */
export function Placeholder({ title, children }: { title: Shown; children?: ReactNode }) {
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScrollView contentContainerClassName="gap-4 p-6">
        <Text variant="display" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
          <ShownText value={title} />
        </Text>
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}
