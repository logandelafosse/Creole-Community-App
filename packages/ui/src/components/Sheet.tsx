import { shownLabel, type Shown } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import * as DialogPrimitive from '@rn-primitives/dialog';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';

import { cn } from '../cn';
import { OnCardProvider } from './OnCard';
import { Text } from './Text';

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Heading: term('key') or text made from data. Also names the sheet for screen readers. */
  title: Shown;
  description?: Shown;
  children?: ReactNode;
  /**
   * For content that may be taller than the room it has: a list of choices at a
   * large text size, or a text field with its buttons above the keyboard.
   */
  scrolls?: boolean;
  /** Stays above what scrolls, such as Done over a long list. */
  fixed?: ReactNode;
  /**
   * Most of the screen's height, on the screen's ground: for a list that
   * scrolls by itself with a bar under it, such as comments. Not with scrolls.
   */
  tall?: boolean;
  className?: string;
};

// A panel that slides up from the bottom. Put a Button with a close label in
// children; tapping outside also closes it.
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  scrolls = false,
  fixed,
  tall = false,
  className,
}: SheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        {/* The scrim dims with the ink in light mode and the night ground in dark,
            so it stays neutral whatever the accent colours are. */}
        <DialogPrimitive.Overlay
          className={cn(
            'absolute inset-0 justify-end bg-foreground/50 dark:bg-background-dark/70',
            // Room for the status bar or notch above a sheet as tall as the screen.
            scrolls && 'pt-16',
            // The screen it is about stays in sight above it.
            tall && 'pt-32',
          )}
        >
          {/* Lifts the panel above the keyboard, on both phones: Android draws edge to
              edge, so the window doesn't shrink for it. The panel's content must then
              leave the keyboard alone (no automaticallyAdjustKeyboardInsets). */}
          <KeyboardAvoidingView
            testID="sheet-keyboard"
            behavior="padding"
            className="flex-1 justify-end"
            // Taps beside the panel reach the scrim, which closes the sheet.
            pointerEvents="box-none"
          >
            <DialogPrimitive.Content
              accessibilityViewIsModal
              className={cn(
                'gap-3 rounded-t-sheet bg-card px-4 pb-10 pt-2.5 dark:bg-card-dark',
                // On the web the dialog adds a box of its own around this one, which has no
                // height to be full of: the window's height less the room above.
                scrolls && 'web:max-h-[calc(100dvh-4rem)] max-h-full',
                tall && 'flex-1 bg-background dark:bg-background-dark',
                className,
              )}
            >
              <View
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
                className="mb-1.5 h-1.5 w-11 self-center rounded-full bg-muted dark:bg-muted-dark"
              />
              <DialogPrimitive.Title asChild>
                <Text
                  variant="title"
                  accessibilityRole="header"
                  accessibilityLabel={shownLabel(title)}
                >
                  <ShownText value={title} />
                </Text>
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description asChild>
                  <Text tone="muted" accessibilityLabel={shownLabel(description)}>
                    <ShownText value={description} />
                  </Text>
                </DialogPrimitive.Description>
              ) : null}
              <OnCardProvider value={!tall}>
                {fixed}
                {tall ? (
                  <View className="flex-1">{children}</View>
                ) : scrolls ? (
                  // One tap reaches a button while the keyboard is up.
                  <ScrollView
                    testID="sheet-scroll"
                    contentContainerClassName="gap-3"
                    keyboardShouldPersistTaps="handled"
                  >
                    {children}
                  </ScrollView>
                ) : (
                  <View className="gap-3">{children}</View>
                )}
              </OnCardProvider>
            </DialogPrimitive.Content>
          </KeyboardAvoidingView>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
