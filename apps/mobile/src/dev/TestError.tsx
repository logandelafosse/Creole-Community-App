import { report } from '@kv/kernel';
import { term } from '@kv/localization';
import { Term } from '@kv/localization/native';
import { Button, Text } from '@kv/ui/native';
import { useState } from 'react';

import { SettingsSection } from '@/settings/SettingsSection';

import { isDevVersion } from './version';

/** At the end of Settings in the dev version: makes an error on purpose, to see it arrive in Sentry. */
export function TestError() {
  const [sent, setSent] = useState(false);
  if (!isDevVersion()) return null;
  const send = () => {
    report(new Error('Test error from the dev version'), { module: 'app', code: 'test_error' });
    setSent(true);
  };
  return (
    <SettingsSection title={term('app.dev.label')}>
      <Button
        testID="dev-test-error"
        variant="secondary"
        label={term('app.dev.testError')}
        onPress={send}
      />
      {sent ? (
        <Text variant="caption" accessibilityLiveRegion="polite">
          <Term k="app.dev.testErrorSent" />
        </Text>
      ) : null}
    </SettingsSection>
  );
}
