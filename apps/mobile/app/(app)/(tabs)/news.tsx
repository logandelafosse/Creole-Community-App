import { NewsList } from '@kv/sources/native';
import { router } from 'expo-router';
import { View } from 'react-native';

import { getClient } from '@/session';

// The News tab (K76): Jou Jòrdi's articles by section. An article opens its
// post's screen, which shows the article's preview above its comments.
export default function NewsScreen() {
  return (
    <View className="flex-1 bg-background dark:bg-background-dark">
      <NewsList client={getClient()} onOpenArticle={(a) => router.push(`/post/${a.postId}`)} />
    </View>
  );
}
