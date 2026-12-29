import { NewsList } from '@kv/sources/native';
import { View } from 'react-native';

import { openFromCard } from '@/post/cardTap';
import { getClient } from '@/session';

// The News tab (K76): Jou Jòrdi's articles by section. An article opens
// its post's screen, which shows the publisher's page (on the web, its preview).
export default function NewsScreen() {
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <NewsList client={getClient()} onOpenArticle={(a) => openFromCard(a.postId)} />
    </View>
  );
}
