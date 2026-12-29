import { term } from '@kv/localization';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { FindPeople } from '@/directory/FindPeople';
import { getClient } from '@/session';

// Members by what they do for work, for whoever needs a hand.
export default function PeopleScreen() {
  return (
    <Placeholder title={term('screens.people.title')}>
      <FindPeople client={getClient()} onOpenPerson={(id) => router.push(`/actor/${id}`)} />
    </Placeholder>
  );
}
