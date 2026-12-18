import { errorText, term } from '@kv/localization';
import { ActionLog } from '@kv/moderation/native';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// The action log (K91). The admin layout lets only admins in; the server
// refuses everyone else as well.
export default function ActionLogScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.admin.log.title')}>
      {client ? (
        <ActionLog client={client} />
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
