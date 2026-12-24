import Ionicons from '@expo/vector-icons/Ionicons';
import type { Shown } from '@kv/localization';
import { color } from '@kv/ui';
import { Card, decorative, ListRow, useColorScheme } from '@kv/ui/native';
import { Fragment } from 'react';
import { View } from 'react-native';

export type LinkRow = {
  title: Shown;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  testID?: string;
};

/**
 * Settings rows that open another screen, in one card: a lavender icon, the
 * name and a chevron, as in "Help and feedback" (iris reskin).
 */
export function LinkRows({ rows }: { rows: LinkRow[] }) {
  const scheme = useColorScheme();
  return (
    <Card className="gap-0 px-4 py-1">
      {rows.map((row, i) => (
        <Fragment key={row.testID ?? i}>
          {i > 0 ? <View className="h-px bg-muted dark:bg-muted-dark" /> : null}
          <ListRow
            testID={row.testID}
            title={row.title}
            onPress={row.onPress}
            className="px-0"
            leading={
              <View
                className="h-12 w-12 items-center justify-center rounded-full bg-info-soft dark:bg-info-soft-dark"
                {...decorative}
              >
                <Ionicons name={row.icon} size={24} color={color('info-ink', scheme)} />
              </View>
            }
            trailing={
              <Ionicons
                name="chevron-forward"
                size={20}
                color={color('muted-foreground', scheme)}
                {...decorative}
              />
            }
          />
        </Fragment>
      ))}
    </Card>
  );
}
