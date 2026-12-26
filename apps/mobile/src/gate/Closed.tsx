import { shownLabel, term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Text } from '@kv/ui/native';

import { Placeholder } from '@/components/Placeholder';

const BODY = term('screens.gate.closed.body');

/** Shown after the age gate closes an account. The screen itself has nothing to press. */
export function Closed() {
  return (
    <Placeholder title={term('screens.gate.closed.title')}>
      <Text accessibilityLabel={shownLabel(BODY)}>
        <ShownText value={BODY} />
      </Text>
    </Placeholder>
  );
}
