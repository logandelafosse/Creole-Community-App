import { errorText, term } from '@kv/localization';
import { WordFilterEditor } from '@kv/moderation/native';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// The word filter (K92). The admin layout lets only admins in; the server
// refuses everyone else as well.
export default function WordFilterScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.admin.wordFilter.title')}>
      {client ? (
        <WordFilterEditor client={client} />
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
