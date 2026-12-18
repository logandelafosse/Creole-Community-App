import { EventEdit } from '@kv/events/native';
import { errorText, term } from '@kv/localization';
import { Text } from '@kv/ui/native';
import { router, useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

// Edit an event I organize (K85). Saved, it goes back to the event.
export default function EditEventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const client = getClient();
  return (
    <Placeholder title={term('screens.eventEdit.title')}>
      {client ? (
        <EventEdit key={id} client={client} eventId={id} onSaved={() => router.back()} />
      ) : (
        <Text tone="muted">{errorText('unavailable')}</Text>
      )}
    </Placeholder>
  );
}
