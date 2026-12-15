import { term } from '@kv/localization';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';

export default function HomeScreen() {
  return (
    <Placeholder title={term('screens.home.title')}>
      <Button
        label={term('screens.home.openEvents')}
        variant="secondary"
        onPress={() => router.push('/events')}
      />
    </Placeholder>
  );
}
