import { LearningList } from '@kv/library/native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getClient } from '@/session';

// The Kouri-Vini learning resources (K79, US-44), one tap from the Library tab.
export default function LearningScreen() {
  const back = () => (router.canGoBack() ? router.back() : router.replace('/library'));
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      <LearningList
        client={getClient()}
        onOpenResource={(r) => router.push(`/resource/${r.id}`)}
        onBack={back}
      />
    </SafeAreaView>
  );
}
