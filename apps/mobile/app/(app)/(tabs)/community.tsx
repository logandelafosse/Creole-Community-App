import { term } from '@kv/localization';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';

export default function CommunityScreen() {
  return (
    <Placeholder title={term('screens.community.title')}>
      <Button
        label={term('screens.community.openEvents')}
        variant="secondary"
        onPress={() => router.push('/events')}
      />
    </Placeholder>
  );
}
