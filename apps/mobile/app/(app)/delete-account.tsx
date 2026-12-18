import { shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';

const SOON = term('screens.deleteAccount.soon');

/** Stand-in until account deletion is built (K96). */
export default function DeleteAccountScreen() {
  return (
    <Placeholder title={term('screens.deleteAccount.title')}>
      <Text accessibilityLabel={shownLabel(SOON)}>
        <ShownText value={SOON} />
      </Text>
    </Placeholder>
  );
}
