import { shownLabel, term } from '@kv/localization';
import { Chip, useColorScheme } from '@kv/ui/native';
import { View } from 'react-native';

import { APPEARANCE_CHOICES, setAppearance, useAppearance } from '@/appearance';

/** Match my phone, Light or Dark, one of three. A choice changes the app at once. */
export function AppearanceSetting() {
  const choice = useAppearance();
  const scheme = useColorScheme();
  return (
    <View
      // The mode the colours are in, for the device test: a chip can be chosen
      // while the screen has not followed.
      testID={`appearance-showing-${scheme}`}
      accessibilityRole="radiogroup"
      accessibilityLabel={shownLabel(term('screens.settings.sections.appearance'))}
      className="flex-row flex-wrap gap-2"
    >
      {APPEARANCE_CHOICES.map((c) => (
        <Chip
          key={c}
          testID={`appearance-${c}`}
          role="radio"
          label={term(`screens.settings.appearance.${c}`)}
          selected={choice === c}
          onPress={() => setAppearance(c)}
        />
      ))}
    </View>
  );
}
