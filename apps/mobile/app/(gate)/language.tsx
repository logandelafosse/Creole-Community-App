import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';

import { Placeholder } from '@/components/Placeholder';

export default function LanguageScreen() {
  return (
    <Placeholder title={term('screens.gate.language.title')}>
      <LanguageSwitch />
    </Placeholder>
  );
}
