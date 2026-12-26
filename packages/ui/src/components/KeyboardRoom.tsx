import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, type ScrollViewProps } from 'react-native';

export type KeyboardRoomProps = {
  children: ReactNode;
  testID?: string;
  /** The height of a navigation header above it, on a tab. */
  headerHeight?: number;
};

/**
 * Makes room for the keyboard on Android, below a list or scroll view that fills
 * the space. The room is made once on each phone. iOS: the scroll view's own
 * `automaticallyAdjustKeyboardInsets`, which also brings the field into view, so
 * set it on what is inside. Android has no such insets and draws edge to edge, so
 * the window doesn't shrink: padding makes the room, and the scroll view then shows
 * the field. On a phone that does shrink the window the padding comes to nothing.
 *
 * A screen with a fixed bar at its bottom, such as a message box, uses a plain
 * `KeyboardAvoidingView` with `behavior="padding"` on both phones instead.
 */
export function KeyboardRoom({ children, testID, headerHeight = 0 }: KeyboardRoomProps) {
  return (
    <KeyboardAvoidingView
      testID={testID}
      className="flex-1"
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
      enabled={Platform.OS === 'android'}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

export type FormScrollProps = Omit<ScrollViewProps, 'automaticallyAdjustKeyboardInsets'> &
  Pick<KeyboardRoomProps, 'headerHeight'>;

/**
 * The scrolling part of a screen with text fields: it ends above the keyboard,
 * and with the keyboard up one tap reaches a button instead of only closing it.
 */
export function FormScroll({ headerHeight, testID = 'form-scroll', ...props }: FormScrollProps) {
  return (
    <KeyboardRoom testID={`${testID}-room`} headerHeight={headerHeight}>
      <ScrollView
        testID={testID}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        {...props}
      />
    </KeyboardRoom>
  );
}
