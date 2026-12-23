import { AdminOnly, SignOutButton, StaffOnly } from '@kv/identity/native';
import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';
import { MessagePolicySetting } from '@kv/messaging/native';
import { NotificationToggles } from '@kv/notifications/native';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { FeedbackInSettings } from '@/feedback/entries';
import { getClient } from '@/session';
import { BlockedView } from '@/settings/BlockedView';
import { SettingsSection } from '@/settings/SettingsSection';
import { signOutOfApp } from '@/signOut';

// Every preference in one place (K94). Each row is its module's component;
// this screen only lays them out and navigates.
export default function SettingsScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.settings.title')}>
      <SettingsSection title={term('screens.settings.sections.account')}>
        <Button
          variant="secondary"
          label={term('screens.settings.editProfile')}
          onPress={() => router.push('/edit-profile')}
        />
        <Button
          variant="secondary"
          label={term('screens.settings.rules')}
          onPress={() => router.push('/community-rules')}
        />
        {client ? <SignOutButton onSignOut={() => signOutOfApp(client)} /> : null}
        <Button
          testID="settings-delete-account"
          variant="destructive"
          label={term('screens.settings.deleteAccount')}
          onPress={() => router.push('/delete-account')}
        />
      </SettingsSection>
      {/* Right after Account, as the design has it (US-FB-01). */}
      <SettingsSection title={term('feedback.title')}>
        <FeedbackInSettings client={client} />
      </SettingsSection>
      <SettingsSection title={term('language.label')}>
        <LanguageSwitch />
      </SettingsSection>
      <SettingsSection title={term('screens.settings.sections.privacy')}>
        <MessagePolicySetting client={client} />
        <SettingsSection level="title" title={term('screens.settings.sections.blocked')}>
          <BlockedView client={client} />
        </SettingsSection>
      </SettingsSection>
      <SettingsSection title={term('screens.settings.sections.notifications')}>
        <NotificationToggles client={client} />
      </SettingsSection>
      <StaffOnly client={client}>
        <SettingsSection title={term('screens.settings.sections.staff')}>
          <AdminOnly client={client}>
            <Button
              variant="secondary"
              label={term('screens.settings.admin')}
              onPress={() => router.push('/admin')}
            />
          </AdminOnly>
          <Button
            variant="secondary"
            label={term('screens.settings.moderation')}
            onPress={() => router.push('/moderation/queue')}
          />
        </SettingsSection>
      </StaffOnly>
    </Placeholder>
  );
}
