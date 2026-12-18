import { term } from '@kv/localization';
import { router, useLocalSearchParams } from 'expo-router';

import { EditPage } from '@/actor/EditPage';
import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// Edit a page I manage (K80). Saved, it goes back to the page.
export default function EditPageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Placeholder title={term('screens.pageEdit.title')}>
      <EditPage key={id} client={getClient()} pageId={id} onSaved={() => router.back()} />
    </Placeholder>
  );
}
