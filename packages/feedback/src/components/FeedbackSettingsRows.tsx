import Ionicons from '@expo/vector-icons/Ionicons';
import { term } from '@kv/localization';
import { color } from '@kv/ui';
import { Badge, Card, decorative, ListRow } from '@kv/ui/native';
import { useColorScheme, View } from 'react-native';

export type FeedbackSettingsRowsProps = {
  /** Items waiting to send on this phone for the signed-in account. */
  waiting: number;
  /** feedback.enabled is off (PRD 3.3): Send feedback says so and opens nothing. */
  off?: boolean;
  onSend: () => void;
  onHistory: () => void;
};

type IconName = 'chatbox-ellipses-outline' | 'file-tray-outline';

/**
 * The rows of Settings' "Help and feedback" (US-FB-01): Send feedback opens
 * Choose; Your feedback opens the list on this phone, with what waits there.
 */
export function FeedbackSettingsRows({
  waiting,
  off = false,
  onSend,
  onHistory,
}: FeedbackSettingsRowsProps) {
  const scheme = useColorScheme();
  const icon = (name: IconName, ground: string, ink: string) => (
    <View
      className={`h-12 w-12 items-center justify-center rounded-full ${ground}`}
      {...decorative}
    >
      <Ionicons name={name} size={24} color={color(ink, scheme)} />
    </View>
  );
  const chevron = (
    <Ionicons
      name="chevron-forward"
      size={20}
      color={color('muted-foreground', scheme)}
      {...decorative}
    />
  );
  return (
    <Card className="gap-0 px-4 py-1">
      <ListRow
        testID="feedback-settings-send"
        title={term('feedback.settings.send')}
        subtitle={term(off ? 'feedback.settings.off' : 'feedback.settings.sendLine')}
        leading={icon(
          'chatbox-ellipses-outline',
          'bg-accent-soft dark:bg-accent-soft-dark',
          'foreground',
        )}
        trailing={off ? null : chevron}
        onPress={onSend}
        disabled={off}
        className="px-0"
      />
      <View className="bg-muted dark:bg-muted-dark h-px" />
      <ListRow
        testID="feedback-settings-history"
        title={term('feedback.history.title')}
        subtitle={waiting > 0 ? term('feedback.settings.waiting', { count: waiting }) : undefined}
        leading={icon('file-tray-outline', 'bg-info-soft dark:bg-info-soft-dark', 'info-ink')}
        trailing={
          <>
            {waiting > 0 ? <Badge tone="strong" label={String(waiting)} /> : null}
            {chevron}
          </>
        }
        onPress={onHistory}
        className="px-0"
      />
    </Card>
  );
}
