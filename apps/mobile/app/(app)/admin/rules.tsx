import { RulesPublisher } from '@kv/identity/native';
import { errorText, term } from '@kv/localization';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';
import { appGate } from '@/gate/appGate';
import { getClient } from '@/session';

// Publishing the community rules (K92). The admin layout lets only admins
// in; the server refuses everyone else as well.
export default function RulesScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.admin.rules.title')}>
      {client ? (
        <RulesPublisher client={client} onPublished={() => void appGate.refresh()} />
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
