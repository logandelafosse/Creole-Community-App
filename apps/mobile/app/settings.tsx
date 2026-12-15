import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';

import { Placeholder } from '@/components/Placeholder';

export default function SettingsScreen() {
  return (
    <Placeholder title={term('screens.settings.title')}>
      <LanguageSwitch />
    </Placeholder>
  );
}
