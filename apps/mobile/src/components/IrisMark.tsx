import { Term } from '@kv/localization/native';
import { decorative, Text, useColorScheme } from '@kv/ui/native';
import { Image, View } from 'react-native';

// The iris from the app icon, without its square: the app's one drawing, in the
// icon's light and dark colours (docs/design/README.md, The iris). The app's name beside or under it
// says what it is, so the picture is hidden from screen readers.
const IRIS = {
  light: require('../../assets/iris-mark.png'),
  dark: require('../../assets/iris-mark-dark.png'),
};

/** The iris at a given size in points. */
export function IrisMark({ size }: { size: number }) {
  const scheme = useColorScheme();
  return (
    <Image
      testID="iris-mark"
      source={IRIS[scheme]}
      style={{ width: size, height: size }}
      accessibilityIgnoresInvertColors
      {...decorative}
    />
  );
}

/** The large iris and the app's name, above the title on the first steps in. */
export function IrisHero() {
  return (
    <View className="items-center gap-1 pb-2 pt-4">
      <IrisMark size={120} />
      <Text variant="display">
        <Term k="app.name" />
      </Text>
    </View>
  );
}
