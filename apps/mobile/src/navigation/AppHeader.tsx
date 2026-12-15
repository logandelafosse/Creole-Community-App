import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, term } from '@kv/localization';
import { LanguageSwitch, Term } from '@kv/localization/native';
import { color } from '@kv/ui';
import { Text } from '@kv/ui/native';
import { router } from 'expo-router';
import { Pressable, useColorScheme, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// The header on every tab, from the approved design: the flag dots and the
// app's name, the EN, FR, KV switch, and Settings one tap away. Each screen
// shows its own title under it.
export function AppHeader() {
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  return (
    <View
      className="flex-row items-center gap-1 bg-background px-2.5 pb-1.5 dark:bg-background-dark"
      style={{ paddingTop: insets.top + 10 }}
    >
      <View className="min-w-0 flex-1 flex-row items-center gap-2 pl-1.5">
        <FlagDots />
        <Text variant="heading" accessibilityRole="header" numberOfLines={1} className="shrink">
          <Term k="app.name" />
        </Text>
      </View>
      <LanguageSwitch compact />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={shownLabel(term('screens.settings.title'))}
        hitSlop={4}
        className="h-11 w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
        onPress={() => router.push('/settings')}
      >
        <Ionicons name="settings-outline" size={24} color={color('foreground', scheme)} />
      </Pressable>
    </View>
  );
}

/** Green, gold and red, the flag's colours, as a small mark before the name. */
export function FlagDots() {
  return (
    <View className="flex-row gap-[3px]" accessibilityElementsHidden importantForAccessibility="no">
      <View className="h-[9px] w-[9px] rounded-full bg-success dark:bg-success-dark" />
      <View className="h-[9px] w-[9px] rounded-full bg-accent dark:bg-accent-dark" />
      <View className="h-[9px] w-[9px] rounded-full bg-destructive dark:bg-destructive-dark" />
    </View>
  );
}
