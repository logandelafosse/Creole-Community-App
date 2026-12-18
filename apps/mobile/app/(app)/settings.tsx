import { AdminOnly, StaffOnly } from '@kv/identity/native';
import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';
import { MessagePolicySetting } from '@kv/messaging/native';
import { NotificationToggles } from '@kv/notifications/native';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { getClient } from '@/session';

export default function SettingsScreen() {
  return (
    <Placeholder title={term('screens.settings.title')}>
      <Button
        variant="secondary"
        label={term('screens.settings.editProfile')}
        onPress={() => router.push('/edit-profile')}
      />
      <LanguageSwitch />
      <MessagePolicySetting client={getClient()} />
      <NotificationToggles client={getClient()} />
      <AdminOnly client={getClient()}>
        <Button
          variant="secondary"
          label={term('screens.settings.admin')}
          onPress={() => router.push('/admin')}
        />
      </AdminOnly>
      <StaffOnly client={getClient()}>
        <Button
          variant="secondary"
          label={term('screens.settings.moderation')}
          onPress={() => router.push('/moderation/queue')}
        />
      </StaffOnly>
    </Placeholder>
  );
}
