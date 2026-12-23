import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';
import { createContext, useContext, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const SharedFooter = createContext<ReactNode>(null);

/**
 * A footer for every Placeholder below it that passes none of its own: the
 * gate puts its feedback link under its steps this way (decision 16).
 */
export const PlaceholderFooter = SharedFooter.Provider;

/**
 * The generic screen container: safe area, scrolling, and the screen's title as
 * its header, with the screen's content below. A footer stays at the bottom,
 * under the scrolling part.
 */
export function Placeholder({
  title,
  children,
  footer,
}: {
  title: Shown;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const shared = useContext(SharedFooter);
  const shown = footer ?? shared;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ScrollView contentContainerClassName="gap-4 p-6">
        <Text variant="display" accessibilityRole="header" accessibilityLabel={shownLabel(title)}>
          <ShownText value={title} />
        </Text>
        {children}
      </ScrollView>
      {shown ? <View className="px-6 pb-7 pt-2">{shown}</View> : null}
    </SafeAreaView>
  );
}
