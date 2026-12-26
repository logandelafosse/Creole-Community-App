import { shownLabel, term, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { ScreenTop, Text } from '@kv/ui/native';
import { router } from 'expo-router';
import { createContext, useContext, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { IrisHero } from './IrisMark';

const SharedFooter = createContext<ReactNode>(null);
const WithBack = createContext(false);

/**
 * A footer for every Placeholder below it that passes none of its own: the
 * gate puts its feedback link under its steps this way (decision 16).
 */
export const PlaceholderFooter = SharedFooter.Provider;

/**
 * Whether the Placeholders below it are opened from another screen and get the
 * round Back button: on for the app's stack, off for the tabs and the gate.
 */
export const PlaceholderBack = WithBack.Provider;

/** Back to the screen before, or Home when the screen was opened directly (a link). */
export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/home');
}

/**
 * The generic screen container: safe area, scrolling, and the screen's top,
 * with the screen's content below. A screen opened from another one gets the
 * kit's ScreenTop (round Back and the name); a tab or gate screen shows its name
 * as a large title. The scrolling part ends above the keyboard. A footer stays at
 * the bottom, under the scrolling part and behind the keyboard.
 */
export function Placeholder({
  title,
  children,
  footer,
  hero = false,
  keyboardShouldPersistTaps,
}: {
  title: Shown;
  /** The large iris and the app's name above the title, on the first steps in. */
  hero?: boolean;
  /** 'handled' lets one tap reach a button while the keyboard is up. */
  keyboardShouldPersistTaps?: 'handled';
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const shared = useContext(SharedFooter);
  const back = useContext(WithBack);
  const shown = footer ?? shared;
  return (
    <SafeAreaView className="flex-1 bg-background dark:bg-background-dark">
      {back ? (
        <ScreenTop
          title={title}
          onBack={goBack}
          backLabel={term('screens.back')}
          backTestID="screen-back"
        />
      ) : null}
      {/* One way per phone, so the room for the keyboard is made once. iOS: the scroll
          view's own insets, which also bring the field into view. Android has none
          and draws edge to edge, so the window doesn't shrink: padding makes the
          room, and its scroll view then shows the field. */}
      <KeyboardAvoidingView
        testID="screen-keyboard"
        className="flex-1"
        behavior="padding"
        enabled={Platform.OS === 'android'}
      >
        <ScrollView
          testID="screen-scroll"
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          automaticallyAdjustKeyboardInsets
          contentContainerClassName={back ? 'gap-4 px-6 pb-6 pt-3' : 'gap-4 p-6'}
        >
          {hero ? <IrisHero /> : null}
          {back ? null : (
            <Text
              variant="display"
              accessibilityRole="header"
              accessibilityLabel={shownLabel(title)}
            >
              <ShownText value={title} />
            </Text>
          )}
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
      {shown ? <View className="px-6 pb-7 pt-2">{shown}</View> : null}
    </SafeAreaView>
  );
}
