import type { Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { decorative, Text } from '@kv/ui/native';
import { View } from 'react-native';

/** The pill that says which language a card's text is in. Hidden from screen readers: the card's label says it. */
export function LanguagePill({ name }: { name: Shown }) {
  return (
    <View
      testID="language-pill"
      className="bg-info-soft dark:bg-info-soft-dark rounded-full px-2.5 py-0.5"
      {...decorative}
    >
      <Text
        variant="caption"
        tone="inherit"
        className="font-body-bold text-info-ink dark:text-info-ink-dark"
      >
        <ShownText value={name} />
      </Text>
    </View>
  );
}
