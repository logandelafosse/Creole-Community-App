import Ionicons from '@expo/vector-icons/Ionicons';
import { shownLabel, t, term } from '@kv/localization';
import { LanguageButton, LanguageSwitch, Term } from '@kv/localization/native';
import { color } from '@kv/ui';
import { Button, Sheet, Text, useColorScheme } from '@kv/ui/native';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IrisMark } from '@/components/IrisMark';

// The header on every tab: the iris from the app icon and the app's name, the
// language, and Notifications and Settings one tap away. The bell has a dot
// while something in the list is unseen. Each screen shows its own title under
// it. The language is one pill with the current code that opens a sheet with
// the four languages, so the name keeps its room on a 320pt screen. Large text
// on a small screen drops the iris and makes the name smaller, so it isn't cut.
export function AppHeader({ unseen = false }: { unseen?: boolean }) {
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const [choosing, setChoosing] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const tight = width / fontScale < 260;
  return (
    <View
      className="flex-row items-center gap-1 bg-background px-2.5 pb-1.5 dark:bg-background-dark"
      style={{ paddingTop: insets.top + 10 }}
    >
      <View className="min-w-0 flex-1 flex-row items-center gap-2 pl-1.5">
        {tight ? null : <IrisMark size={28} />}
        <Text variant={tight ? 'title' : 'heading'} accessibilityRole="header" className="shrink">
          <Term k="app.name" />
        </Text>
      </View>
      <LanguageButton onPress={() => setChoosing(true)} />
      <Sheet open={choosing} onOpenChange={setChoosing} title={term('language.label')}>
        <LanguageSwitch onCard onChange={() => setChoosing(false)} />
        <Button variant="ghost" label={term('language.close')} onPress={() => setChoosing(false)} />
      </Sheet>
      <Pressable
        testID="header-notifications"
        accessibilityRole="button"
        accessibilityLabel={[
          shownLabel(term('screens.notifications.title')),
          ...(unseen ? [t('notifications.unseen')] : []),
        ].join(', ')}
        hitSlop={4}
        className="h-11 w-11 items-center justify-center rounded-full active:bg-muted dark:active:bg-muted-dark"
        onPress={() => router.push('/notifications')}
      >
        <Ionicons name="notifications-outline" size={24} color={color('foreground', scheme)} />
        {unseen ? (
          <View
            testID="notifications-dot"
            className="absolute right-2 top-2 h-3 w-3 rounded-full border-2 border-background bg-primary dark:border-background-dark dark:bg-primary-dark"
          />
        ) : null}
      </Pressable>
      <Pressable
        testID="header-settings"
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
