import { shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';
import { appGate } from '@/gate/appGate';
import { ProfileEditor } from '@/profile/ProfileEditor';
import { getClient } from '@/session';

const INTRO = term('screens.gate.profile.intro');

// The sign-up profile step (K36): only a name is needed, and Skip moves on.
export default function ProfileScreen() {
  return (
    <Placeholder title={term('screens.gate.profile.title')}>
      <Text accessibilityLabel={shownLabel(INTRO)}>
        <ShownText value={INTRO} />
      </Text>
      <ProfileEditor client={getClient()} mode="setup" onDone={() => appGate.finishProfile()} />
    </Placeholder>
  );
}
