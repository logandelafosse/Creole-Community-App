import { LibraryList } from '@kv/library/native';
import { router } from 'expo-router';
import { View } from 'react-native';

import { getClient } from '@/session';

// The Library tab (K79): Nouzòt's resources by search, language and type. A
// resource opens its screen; Learn a language opens the learning resources.
export default function LibraryScreen() {
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <LibraryList
        client={getClient()}
        onOpenResource={(r) => router.push(`/resource/${r.id}`)}
        onOpenLearning={() => router.push('/learning')}
      />
    </View>
  );
}
