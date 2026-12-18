import { term } from '@kv/localization';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { Directory } from '@/directory/Directory';
import { getClient } from '@/session';

// The directory of Creole organizations and businesses (K80).
export default function DirectoryScreen() {
  return (
    <Placeholder title={term('screens.directory.title')}>
      <Directory client={getClient()} onOpenPage={(id) => router.push(`/actor/${id}`)} />
    </Placeholder>
  );
}
