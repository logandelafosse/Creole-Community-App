import { ResourceDetail } from '@kv/library/native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { VideoPlayer } from '@/library/VideoPlayer';
import { getClient } from '@/session';

// One library resource (K79); a YouTube video plays in it, and any
// other link opens in the phone's own browser.
export default function ResourceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/library'));
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <ResourceDetail
        key={id}
        client={getClient()}
        resourceId={id}
        player={VideoPlayer}
        onBack={back}
      />
    </SafeAreaView>
  );
}
