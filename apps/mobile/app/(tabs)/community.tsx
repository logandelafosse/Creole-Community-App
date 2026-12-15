import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';

export default function CommunityScreen() {
  return (
    <Placeholder title="Community">
      <Button label="Events" variant="secondary" onPress={() => router.push('/events')} />
    </Placeholder>
  );
}
