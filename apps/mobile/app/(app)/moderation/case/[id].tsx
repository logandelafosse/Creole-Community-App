import { term } from '@kv/localization';
import { CaseView } from '@kv/moderation/native';
import { router, useLocalSearchParams } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { CasePhotos } from '@/moderation/CasePhotos';
import { getClient } from '@/session';

// One moderation case (K88); the server refuses anyone but moderators and admins.
export default function ModerationCaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/moderation/queue'));
  return (
    <Placeholder title={term('screens.moderation.case.title')}>
      <CaseView
        key={id}
        client={getClient()}
        caseId={id}
        onDone={back}
        onOpenActor={(actorId) => router.push(`/actor/${actorId}`)}
        renderPhotos={(ids) => <CasePhotos client={getClient()} ids={ids} />}
      />
    </Placeholder>
  );
}
