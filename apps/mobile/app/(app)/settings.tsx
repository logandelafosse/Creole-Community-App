import { AdminOnly, SignOutButton, StaffOnly } from '@kv/identity/native';
import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';
import { MessagePolicySetting } from '@kv/messaging/native';
import { NotificationToggles } from '@kv/notifications/native';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { TestError } from '@/dev/TestError';
import { FeedbackInSettings } from '@/feedback/entries';
import { getClient } from '@/session';
import { AppearanceSetting } from '@/settings/AppearanceSetting';
import { BlockedView } from '@/settings/BlockedView';
import { LinkRows } from '@/settings/LinkRows';
import { MutedView } from '@/settings/MutedView';
import { SettingsSection } from '@/settings/SettingsSection';
import { signOutOfApp } from '@/signOut';

// Every preference in one place (K94). Each row is its module's component;
// this screen only lays them out and navigates.
export default function SettingsScreen() {
  const client = getClient();
  return (
    <Placeholder title={term('screens.settings.title')}>
      <SettingsSection title={term('screens.settings.sections.account')}>
        <LinkRows
          rows={[
            {
              title: term('screens.settings.editProfile'),
              icon: 'person-outline',
              onPress: () => router.push('/edit-profile'),
            },
            {
              title: term('screens.settings.rules'),
              icon: 'book-outline',
              onPress: () => router.push('/community-rules'),
            },
          ]}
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
      <SettingsSection title={term('screens.settings.sections.appearance')}>
        <AppearanceSetting />
      </SettingsSection>
      <SettingsSection title={term('screens.settings.sections.privacy')}>
        <MessagePolicySetting client={client} />
        <SettingsSection level="title" title={term('screens.settings.sections.blocked')}>
          <BlockedView client={client} />
        </SettingsSection>
        <SettingsSection level="title" title={term('screens.settings.sections.muted')}>
          <MutedView client={client} />
        </SettingsSection>
      </SettingsSection>
      <SettingsSection title={term('screens.settings.sections.notifications')}>
        <NotificationToggles client={client} />
      </SettingsSection>
      <StaffOnly client={client}>
        <SettingsSection title={term('screens.settings.sections.staff')}>
          <AdminOnly client={client}>
            <LinkRows
              rows={[
                {
                  title: term('screens.settings.admin'),
                  icon: 'construct-outline',
                  onPress: () => router.push('/admin'),
                },
              ]}
            />
          </AdminOnly>
          <LinkRows
            rows={[
              {
                title: term('screens.settings.moderation'),
                icon: 'shield-checkmark-outline',
                onPress: () => router.push('/moderation/queue'),
              },
              {
                title: term('screens.settings.claims'),
                icon: 'flag-outline',
                onPress: () => router.push('/moderation/claims'),
              },
            ]}
          />
        </SettingsSection>
      </StaffOnly>
      <TestError />
    </Placeholder>
  );
}
