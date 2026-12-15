import { term } from '@kv/localization';

import { Placeholder } from '@/components/Placeholder';
import { ProfileEditor } from '@/profile/ProfileEditor';
import { getClient } from '@/session';

// Edit your own profile (K36): the same fields as the sign-up step.
export default function EditProfileScreen() {
  return (
    <Placeholder title={term('screens.profileEdit.title')}>
      <ProfileEditor client={getClient()} mode="edit" />
    </Placeholder>
  );
}
