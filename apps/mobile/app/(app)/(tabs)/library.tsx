import { LibraryList } from '@kv/library/native';
import { KeyboardRoom } from '@kv/ui/native';
import { router } from 'expo-router';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext } from 'react';
import { View } from 'react-native';

import { getClient } from '@/session';

// The Library tab (K79): Nouzòt's resources by search, language and type. A
// resource opens its screen; Learn a language opens the learning resources.
export default function LibraryScreen() {
  const headerHeight = useContext(HeaderHeightContext);
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <KeyboardRoom testID="library-room" headerHeight={headerHeight}>
        <LibraryList
          client={getClient()}
          onOpenResource={(r) => router.push(`/resource/${r.id}`)}
          onOpenLearning={() => router.push('/learning')}
        />
      </KeyboardRoom>
    </View>
  );
}
