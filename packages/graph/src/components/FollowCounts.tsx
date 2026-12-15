import { t, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';
import { Pressable, View } from 'react-native';

import type { FollowCounts as Counts } from '../index';

export type FollowCountsProps = {
  counts: Counts;
  onFollowers: () => void;
  onFollowing: () => void;
};

function Count({
  value,
  label,
  a11y,
  onPress,
  testID,
}: {
  value: number;
  label: Shown;
  a11y: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={onPress}
      className="min-h-12 min-w-24 items-center justify-center rounded-full px-4 active:scale-[0.97]"
    >
      <Text variant="title">{value}</Text>
      <Text variant="caption" tone="muted">
        <ShownText value={label} />
      </Text>
    </Pressable>
  );
}

/** Followers and Following counts; each opens its list. */
export function FollowCounts({ counts, onFollowers, onFollowing }: FollowCountsProps) {
  return (
    <View className="flex-row justify-center gap-4">
      <Count
        testID="follow-counts-followers"
        value={counts.followers}
        label={term('graph.followers')}
        a11y={t('graph.followersCount', { count: counts.followers })}
        onPress={onFollowers}
      />
      <Count
        testID="follow-counts-following"
        value={counts.following}
        label={term('graph.followingList')}
        a11y={t('graph.followingCount', { count: counts.following })}
        onPress={onFollowing}
      />
    </View>
  );
}
