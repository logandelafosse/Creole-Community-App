import { term } from '@kv/localization';
import { CaseView } from '@kv/moderation/native';
import { router, useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { CasePhotos } from '@/moderation/CasePhotos';
import { getClient } from '@/session';

// One report in a group (K89): an organizer hides, restores or dismisses.
// The server checks the case is in a group the caller organizes.
export default function GroupCaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/community'));
  return (
    <Placeholder title={term('screens.group.caseTitle')}>
      <CaseView
        key={id}
        client={getClient()}
        caseId={id}
        scope="group"
        onDone={back}
        onOpenActor={(actorId) => router.push(`/actor/${actorId}`)}
        renderPhotos={(ids) => <CasePhotos client={getClient()} ids={ids} />}
      />
    </Placeholder>
  );
}
