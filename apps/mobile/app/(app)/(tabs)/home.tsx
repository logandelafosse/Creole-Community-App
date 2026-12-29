import { router } from 'expo-router';

import { HomeFeed } from '@/feed/HomeFeed';
import { openFromCard } from '@/post/cardTap';
import { getClient } from '@/session';

// The Home tab (K52). Following with no follows points to the Community tab,
// where people, pages and groups are found; the gate's suggestions step is
// for sign-up only.
export default function HomeScreen() {
  return (
    <HomeFeed
      client={getClient()}
      onCompose={() => router.push('/compose')}
      onOpenPost={openFromCard}
      onOpenAuthor={(id) => router.push(`/actor/${id}`)}
      onFindPeople={() => router.navigate('/community')}
      onEvents={() => router.push('/events')}
    />
  );
}
